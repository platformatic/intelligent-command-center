CREATE TABLE notification_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  providers TEXT[] NOT NULL,
  email_recipients TEXT[] NOT NULL,
  slack_channel TEXT NOT NULL,
  minimum_level TEXT NOT NULL CHECK (minimum_level IN ('info', 'warn', 'critical')),
  excluded_services TEXT[] NOT NULL
);
