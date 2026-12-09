-- Neuer Produktname: Panels, die noch den alten Standardnamen gespeichert haben, heißen jetzt "Caracal".
-- Selbst gewählte Namen bleiben unverändert.
UPDATE `Setting`
SET `value` = JSON_SET(`value`, '$.panelName', 'Caracal'), `updatedAt` = CURRENT_TIMESTAMP(3)
WHERE `key` = 'general'
  AND JSON_UNQUOTE(JSON_EXTRACT(`value`, '$.panelName')) = 'GameServerPanel';
