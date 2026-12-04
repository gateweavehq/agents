-- Older Mail receiver rows cannot distinguish their starter secret from one installed by Mail.
UPDATE `triggers` SET `active` = 0, `secret_start` = '' WHERE `mail_ingress` IS NOT NULL;
