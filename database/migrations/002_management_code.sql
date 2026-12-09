-- Apply once after 001_initial.sql. Same definition as server/management-code.sql:
-- skip this file if bookings.management_code_hash already exists.
-- NULL rows (demo data) can only be cancelled by a site administrator.
ALTER TABLE bookings
    ADD COLUMN management_code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;
