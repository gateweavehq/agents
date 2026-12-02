-- Flows under way when this lands stored their state as plain text, which the hashed
-- comparison would never match; end them here instead, so nobody holds a half-usable flow.
-- This writes rows, which a registry frozen for a workspace move refuses: there it fails
-- until the move ends, so deploy when no move is running.
UPDATE mcp_oauth SET state = NULL, state_by = NULL WHERE state IS NOT NULL;--> statement-breakpoint
DELETE FROM track_connections;
