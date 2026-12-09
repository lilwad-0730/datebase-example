-- Apply once after 001_initial.sql if bookings lacks management_code_hash.
-- Existing demo bookings remain cancellable by a site administrator.
ALTER TABLE bookings
    ADD COLUMN management_code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;
