package token

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

const (
	nodeUUID   = "e4fd3ef5-6461-4829-a2d1-a21c27aecde1"
	serverUUID = "9f1c2b7e-4d3a-4f5b-8c6d-1e2f3a4b5c6d"
)

func sign(t *testing.T, key ed25519.PrivateKey, kid string, head map[string]any, claims Claims) string {
	t.Helper()
	if head == nil {
		head = map[string]any{"alg": "EdDSA", "typ": "JWT", "kid": kid}
	}
	h, _ := json.Marshal(head)
	c, _ := json.Marshal(claims)
	input := base64.RawURLEncoding.EncodeToString(h) + "." + base64.RawURLEncoding.EncodeToString(c)
	return input + "." + base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, []byte(input)))
}

type clock struct{ now time.Time }

func (c *clock) Now() time.Time { return c.now }

func setup(t *testing.T) (*Verifier, ed25519.PrivateKey, *clock, *int) {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	fetches := 0
	c := &clock{now: time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)}
	source := func(context.Context) (map[string]ed25519.PublicKey, error) {
		fetches++
		return map[string]ed25519.PublicKey{"k1": public}, nil
	}
	v := NewVerifier(nodeUUID, source, c.Now)
	return v, private, c, &fetches
}

func claimsAt(now time.Time) Claims {
	return Claims{
		Issuer: "http://panel", Subject: "user1", Audience: nodeUUID, ServerUUID: serverUUID,
		Permissions: []string{"control.console.read"}, ID: "jti1",
		IssuedAt: now.Unix(), ExpiresAt: now.Add(10 * time.Minute).Unix(), Purpose: PurposeConsole,
	}
}

func TestVerify(t *testing.T) {
	v, key, c, fetches := setup(t)
	c.now = c.now.Add(5 * time.Second)
	ctx := context.Background()
	valid := claimsAt(c.now)
	claims, err := v.Verify(ctx, sign(t, key, "k1", nil, valid), serverUUID, PurposeConsole)
	if err != nil || !claims.Has("control.console.read") || claims.Has("control.console.write") {
		t.Fatalf("gültiges Token: %+v %v", claims, err)
	}
	if *fetches != 1 {
		t.Errorf("Schlüssel %d-mal geladen", *fetches)
	}

	_, other, _ := ed25519.GenerateKey(rand.Reader)
	cases := map[string]struct {
		token string
		want  error
	}{
		"fremde Signatur":       {sign(t, other, "k1", nil, valid), ErrInvalid},
		"anderer Algorithmus":   {sign(t, key, "k1", map[string]any{"alg": "none", "kid": "k1"}, valid), ErrInvalid},
		"unbekannter Schlüssel": {sign(t, key, "k2", nil, valid), ErrInvalid},
		"Müll":                  {"abc.def", ErrInvalid},
	}
	wrongNode := valid
	wrongNode.Audience = "00000000-0000-0000-0000-000000000000"
	cases["andere Node"] = struct {
		token string
		want  error
	}{sign(t, key, "k1", nil, wrongNode), ErrInvalid}
	tooLong := valid
	tooLong.ExpiresAt = c.now.Add(time.Hour).Unix()
	cases["zu lange Laufzeit"] = struct {
		token string
		want  error
	}{sign(t, key, "k1", nil, tooLong), ErrInvalid}
	for name, tc := range cases {
		if _, err := v.Verify(ctx, tc.token, serverUUID, PurposeConsole); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := v.Verify(ctx, sign(t, key, "k1", nil, valid), "00000000-0000-0000-0000-000000000001", PurposeConsole); !errors.Is(err, ErrInvalid) {
		t.Errorf("anderer Server: %v", err)
	}
	if _, err := v.Verify(ctx, sign(t, key, "k1", nil, valid), serverUUID, PurposeDownload); !errors.Is(err, ErrInvalid) {
		t.Errorf("anderer Zweck: %v", err)
	}
	download := valid
	download.Purpose, download.Path, download.ID = PurposeDownload, "/server.properties", "dl1"
	raw := sign(t, key, "k1", nil, download)
	if claims, err := v.Consume(ctx, raw, serverUUID, PurposeDownload); err != nil || claims.Path != "/server.properties" {
		t.Errorf("Einmal-Token: %+v %v", claims, err)
	}
	if _, err := v.Consume(ctx, raw, serverUUID, PurposeDownload); !errors.Is(err, ErrUsed) {
		t.Errorf("Einmal-Token zweimal verwendet: %v", err)
	}

	c.now = c.now.Add(11 * time.Minute)
	if _, err := v.Verify(ctx, sign(t, key, "k1", nil, valid), serverUUID, PurposeConsole); !errors.Is(err, ErrExpired) {
		t.Errorf("abgelaufen: %v", err)
	}
}

func TestRevocation(t *testing.T) {
	v, key, c, _ := setup(t)
	ctx := context.Background()
	old := claimsAt(c.now.Add(-time.Minute))
	if _, err := v.Verify(ctx, sign(t, key, "k1", nil, old), serverUUID, PurposeConsole); !errors.Is(err, ErrRevoked) {
		t.Errorf("vor dem Start des Daemons ausgestellt: %v", err)
	}

	c.now = c.now.Add(10 * time.Second)
	first := claimsAt(c.now)
	token := sign(t, key, "k1", nil, first)
	if _, err := v.Verify(ctx, token, serverUUID, PurposeConsole); err != nil {
		t.Fatal(err)
	}
	c.now = c.now.Add(2 * time.Second)
	v.Revoke(serverUUID, []string{"user2"})
	if _, err := v.Verify(ctx, token, serverUUID, PurposeConsole); err != nil {
		t.Errorf("Sperre für anderen Nutzer betrifft user1: %v", err)
	}
	v.Revoke(serverUUID, []string{"user1"})
	if _, err := v.Verify(ctx, token, serverUUID, PurposeConsole); !errors.Is(err, ErrRevoked) || !v.IsRevoked(first) {
		t.Errorf("gesperrt: %v", err)
	}
	c.now = c.now.Add(2 * time.Second)
	fresh := claimsAt(c.now)
	if _, err := v.Verify(ctx, sign(t, key, "k1", nil, fresh), serverUUID, PurposeConsole); err != nil {
		t.Errorf("neues Token nach Sperre: %v", err)
	}
	v.Revoke(serverUUID, nil)
	if _, err := v.Verify(ctx, sign(t, key, "k1", nil, fresh), serverUUID, PurposeConsole); !errors.Is(err, ErrRevoked) {
		t.Errorf("Sperre für alle: %v", err)
	}
}

func TestKeyRefreshIsRateLimited(t *testing.T) {
	v, key, c, fetches := setup(t)
	c.now = c.now.Add(time.Second)
	ctx := context.Background()
	for range 5 {
		_, _ = v.Verify(ctx, sign(t, key, "unknown", nil, claimsAt(c.now)), serverUUID, PurposeConsole)
	}
	if *fetches != 1 {
		t.Errorf("unbekannte Schlüssel-ID lädt %d-mal", *fetches)
	}
	c.now = c.now.Add(keyRefreshInterval)
	_, _ = v.Verify(ctx, sign(t, key, "unknown", nil, claimsAt(c.now)), serverUUID, PurposeConsole)
	if *fetches != 2 {
		t.Errorf("nach Ablauf: %d", *fetches)
	}
}

func TestParsePublicKey(t *testing.T) {
	public, _, _ := ed25519.GenerateKey(rand.Reader)
	parsed, err := ParsePublicKey(base64.RawURLEncoding.EncodeToString(public))
	if err != nil || !parsed.Equal(public) {
		t.Fatal(err)
	}
	if _, err := ParsePublicKey("kurz"); err == nil {
		t.Error("kurzer Schlüssel akzeptiert")
	}
}
