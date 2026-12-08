// Package token prüft die Tokens, mit denen sich Browser beim Daemon anmelden: Konsole (WebSocket),
// Uploads und Downloads.
//
// Das Panel signiert sie als JWT mit Ed25519 ("EdDSA"); der Daemon kennt nur die öffentlichen Schlüssel.
// Ein kompromittierter Daemon kann deshalb keine Tokens für andere Nodes ausstellen.
package token

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

// MaxLifetime: Tokens mit längerer Laufzeit werden abgelehnt.
const MaxLifetime = 15 * time.Minute

// clockSkew gleicht leicht abweichende Uhren von Panel und Node aus.
const clockSkew = 30 * time.Second

// keyRefreshInterval: so oft holt der Daemon die Schlüssel bei unbekannter Schlüssel-ID höchstens neu.
const keyRefreshInterval = 30 * time.Second

var (
	// ErrInvalid: Format, Signatur oder Inhalt stimmen nicht.
	ErrInvalid = errors.New("Token ungültig")
	// ErrExpired: das Token ist abgelaufen.
	ErrExpired = errors.New("Token abgelaufen")
	// ErrRevoked: das Token wurde vor einer Sperre ausgestellt.
	ErrRevoked = errors.New("Token gesperrt")
	// ErrUsed: ein Einmal-Token (Download) wurde schon verwendet.
	ErrUsed = errors.New("Token bereits verwendet")
)

// Zwecke eines Tokens. Ein Token gilt nur für den Zweck, für den das Panel es ausgestellt hat.
const (
	PurposeConsole  = "console"
	PurposeUpload   = "upload"
	PurposeDownload = "download"
	// PurposeBackup: Herunterladen eines Backups; Path ist die UUID des Backups.
	PurposeBackup = "backup"
	// PurposeTransfer: Eine andere Node schickt die Dateien eines Servers (Transfer); Subject ist der Admin.
	PurposeTransfer = "transfer"
)

// Claims ist der Inhalt eines Tokens (signDaemonToken in apps/panel).
type Claims struct {
	Issuer      string   `json:"iss"`
	Subject     string   `json:"sub"`
	Audience    string   `json:"aud"`
	ServerUUID  string   `json:"server_uuid"`
	Permissions []string `json:"permissions"`
	ID          string   `json:"jti"`
	IssuedAt    int64    `json:"iat"`
	ExpiresAt   int64    `json:"exp"`
	Purpose     string   `json:"purpose"`
	// Path ist bei Downloads die Datei, bei Uploads der Zielordner (Schreibweise für Nutzer).
	Path string `json:"path,omitempty"`
}

// Expires ist der Ablaufzeitpunkt.
func (c Claims) Expires() time.Time { return time.Unix(c.ExpiresAt, 0) }

// Issued ist der Ausstellungszeitpunkt.
func (c Claims) Issued() time.Time { return time.Unix(c.IssuedAt, 0) }

// Has meldet, ob das Token ein Recht enthält.
func (c Claims) Has(permission string) bool {
	for _, granted := range c.Permissions {
		if granted == permission {
			return true
		}
	}
	return false
}

// KeySource liefert die öffentlichen Schlüssel des Panels nach Schlüssel-ID.
type KeySource func(ctx context.Context) (map[string]ed25519.PublicKey, error)

// Verifier prüft Tokens für eine Node.
type Verifier struct {
	audience string
	source   KeySource
	now      func() time.Time

	mu          sync.Mutex
	keys        map[string]ed25519.PublicKey
	lastRefresh time.Time
	// notBefore: Tokens, die vorher ausgestellt wurden, gelten nicht (Start des Daemons).
	notBefore time.Time
	// revoked: Sperren je Server und Nutzer ("" = alle Nutzer) mit Zeitpunkt.
	revoked map[revocationKey]time.Time
	// used: verbrauchte Einmal-Tokens bis zu ihrem Ablauf.
	used map[string]time.Time
}

type revocationKey struct {
	server string
	user   string
}

// NewVerifier erzeugt die Prüfung für die Node audience (ihre UUID). Tokens, die vor dem Start des
// Daemons ausgestellt wurden, gelten nicht: Sperren überdauern so auch einen Neustart, und Browser holen
// sich beim Wiederverbinden ohnehin ein neues Token.
func NewVerifier(audience string, source KeySource, now func() time.Time) *Verifier {
	if now == nil {
		now = time.Now
	}
	return &Verifier{
		audience:  audience,
		source:    source,
		now:       now,
		keys:      map[string]ed25519.PublicKey{},
		notBefore: now().Truncate(time.Second),
		revoked:   map[revocationKey]time.Time{},
		used:      map[string]time.Time{},
	}
}

// Refresh lädt die Schlüssel neu.
func (v *Verifier) Refresh(ctx context.Context) error {
	keys, err := v.source(ctx)
	v.mu.Lock()
	defer v.mu.Unlock()
	v.lastRefresh = v.now()
	if err != nil {
		return err
	}
	if len(keys) == 0 {
		return errors.New("Panel hat keine Schlüssel geliefert")
	}
	v.keys = keys
	return nil
}

func (v *Verifier) key(ctx context.Context, id string) (ed25519.PublicKey, bool) {
	v.mu.Lock()
	key, ok := v.keys[id]
	stale := v.now().Sub(v.lastRefresh) >= keyRefreshInterval
	v.mu.Unlock()
	if ok || !stale {
		return key, ok
	}
	if err := v.Refresh(ctx); err != nil {
		return nil, false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	key, ok = v.keys[id]
	return key, ok
}

type header struct {
	Algorithm string `json:"alg"`
	Type      string `json:"typ"`
	KeyID     string `json:"kid"`
}

// Verify prüft Signatur, Laufzeit, Node, Server, Zweck und Sperren und liefert den Inhalt.
func (v *Verifier) Verify(ctx context.Context, raw, serverUUID, purpose string) (Claims, error) {
	parts := strings.Split(raw, ".")
	if len(raw) > 8192 || len(parts) != 3 {
		return Claims{}, ErrInvalid
	}
	var head header
	if err := decodeSegment(parts[0], &head); err != nil || head.Algorithm != "EdDSA" || head.KeyID == "" {
		return Claims{}, ErrInvalid
	}
	key, ok := v.key(ctx, head.KeyID)
	if !ok {
		return Claims{}, ErrInvalid
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !ed25519.Verify(key, []byte(parts[0]+"."+parts[1]), signature) {
		return Claims{}, ErrInvalid
	}
	var claims Claims
	if err := decodeSegment(parts[1], &claims); err != nil {
		return Claims{}, ErrInvalid
	}
	now := v.now()
	switch {
	case claims.Audience != v.audience, claims.ServerUUID != serverUUID, claims.Subject == "", claims.ID == "",
		claims.Purpose != purpose:
		return Claims{}, ErrInvalid
	case claims.ExpiresAt <= claims.IssuedAt, claims.Expires().Sub(claims.Issued()) > MaxLifetime:
		return Claims{}, ErrInvalid
	case claims.Issued().After(now.Add(clockSkew)):
		return Claims{}, ErrInvalid
	case !claims.Expires().After(now):
		return Claims{}, ErrExpired
	}
	if v.isRevoked(claims) {
		return Claims{}, ErrRevoked
	}
	return claims, nil
}

// Consume prüft ein Einmal-Token und markiert es als verbraucht; ein zweiter Aufruf scheitert.
func (v *Verifier) Consume(ctx context.Context, raw, serverUUID, purpose string) (Claims, error) {
	claims, err := v.Verify(ctx, raw, serverUUID, purpose)
	if err != nil {
		return Claims{}, err
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	now := v.now()
	for id, expires := range v.used {
		if now.After(expires.Add(clockSkew)) {
			delete(v.used, id)
		}
	}
	if _, ok := v.used[claims.ID]; ok {
		return Claims{}, ErrUsed
	}
	v.used[claims.ID] = claims.Expires()
	return claims, nil
}

func decodeSegment(segment string, target any) error {
	data, err := base64.RawURLEncoding.DecodeString(segment)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("JSON: %w", err)
	}
	return nil
}

// Revoke sperrt alle Tokens für den Server, die bis jetzt ausgestellt wurden: für die genannten Nutzer
// oder, ohne Nutzer, für alle.
func (v *Verifier) Revoke(serverUUID string, users []string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	now := v.now()
	v.pruneLocked(now)
	if len(users) == 0 {
		v.revoked[revocationKey{server: serverUUID}] = now
		return
	}
	for _, user := range users {
		v.revoked[revocationKey{server: serverUUID, user: user}] = now
	}
}

// IsRevoked meldet, ob ein bereits geprüftes Token inzwischen gesperrt ist.
func (v *Verifier) IsRevoked(claims Claims) bool {
	return v.isRevoked(claims)
}

func (v *Verifier) isRevoked(claims Claims) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	issued := claims.Issued()
	if issued.Before(v.notBefore) {
		return true
	}
	for _, key := range []revocationKey{{server: claims.ServerUUID}, {server: claims.ServerUUID, user: claims.Subject}} {
		if at, ok := v.revoked[key]; ok && !issued.After(at) {
			return true
		}
	}
	return false
}

// pruneLocked vergisst Sperren, die kein gültiges Token mehr betreffen können.
func (v *Verifier) pruneLocked(now time.Time) {
	for key, at := range v.revoked {
		if now.Sub(at) > MaxLifetime+clockSkew {
			delete(v.revoked, key)
		}
	}
}

// ParsePublicKey liest einen öffentlichen Schlüssel (32 Byte, base64url ohne Auffüllung).
func ParsePublicKey(encoded string) (ed25519.PublicKey, error) {
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(data) != ed25519.PublicKeySize {
		return nil, errors.New("öffentlicher Schlüssel ungültig")
	}
	return ed25519.PublicKey(data), nil
}
