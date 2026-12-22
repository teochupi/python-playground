CREATE INDEX snippets_expiration
ON snippets (expires_at)
WHERE expires_at IS NOT NULL;
