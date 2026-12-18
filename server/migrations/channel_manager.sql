-- Run once in the existing Ewalel database using a schema administrator.
-- New tables only. Does not change or delete any existing tables or bookings.
CREATE TABLE IF NOT EXISTS ew_channel_connections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  cottage_id VARCHAR(20) NOT NULL,
  platform ENUM('airbnb','booking_com') NOT NULL,
  calendar_url VARCHAR(2048) NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  last_success DATETIME NULL,
  last_attempt DATETIME NULL,
  sync_status ENUM('pending','ok','error') NOT NULL DEFAULT 'pending',
  UNIQUE KEY uq_ew_channel (cottage_id,platform)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ew_channel_events (
  connection_id BIGINT UNSIGNED NOT NULL,
  event_key CHAR(64) CHARACTER SET ascii NOT NULL,
  check_in DATE NOT NULL,
  check_out DATE NOT NULL,
  PRIMARY KEY (connection_id,event_key),
  KEY idx_ew_event_dates (connection_id,check_in,check_out),
  CONSTRAINT fk_ew_channel_events FOREIGN KEY (connection_id) REFERENCES ew_channel_connections(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ew_calendar_exports (
  cottage_id VARCHAR(20) NOT NULL,
  platform ENUM('airbnb','booking_com') NOT NULL,
  token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY(cottage_id,platform),
  UNIQUE KEY uq_ew_export_token(token)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
