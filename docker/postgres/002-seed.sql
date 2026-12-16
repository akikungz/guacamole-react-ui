-- Demo data for the end-to-end stack. Runs once, after 001-schema.sql, on the
-- first start of the postgres container.

-- Regular (non-admin) user: demo / demo
-- Guacamole stores SHA-256(password || UPPERCASE_HEX(salt)).
INSERT INTO guacamole_entity (name, type) VALUES ('demo', 'USER');
INSERT INTO guacamole_user (entity_id, password_hash, password_salt, password_date, full_name)
SELECT entity_id,
       sha256(convert_to('demo' || upper(encode(decode('a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90', 'hex'), 'hex')), 'UTF8')),
       decode('a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90', 'hex'),
       CURRENT_TIMESTAMP,
       'Demo User'
FROM guacamole_entity WHERE name = 'demo' AND type = 'USER';

-- Connection groups
INSERT INTO guacamole_connection_group (connection_group_name, type)
VALUES ('Lab desktops', 'ORGANIZATIONAL'),
       ('SSH pool (load balanced)', 'BALANCING');

-- Connections
INSERT INTO guacamole_connection (connection_name, protocol, parent_id)
VALUES ('Linux shell', 'ssh', NULL),
       ('X11 desktop', 'vnc',
        (SELECT connection_group_id FROM guacamole_connection_group WHERE connection_group_name = 'Lab desktops')),
       ('SSH node A', 'ssh',
        (SELECT connection_group_id FROM guacamole_connection_group WHERE connection_group_name = 'SSH pool (load balanced)')),
       ('SSH node B', 'ssh',
        (SELECT connection_group_id FROM guacamole_connection_group WHERE connection_group_name = 'SSH pool (load balanced)'));

-- SSH parameters (shared by all ssh connections)
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT c.connection_id, p.name, p.value
FROM guacamole_connection c
CROSS JOIN (VALUES
    ('hostname',      'ssh-target'),
    ('port',          '2222'),
    ('username',      'demo'),
    ('password',      'demo'),
    ('enable-sftp',   'true'),
    ('sftp-root-directory', '/config'),
    ('color-scheme',  'gray-black'),
    ('font-size',     '11')
) AS p(name, value)
WHERE c.protocol = 'ssh';

-- VNC parameters
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT c.connection_id, p.name, p.value
FROM guacamole_connection c
CROSS JOIN (VALUES
    ('hostname', 'vnc-target'),
    ('port',     '5900'),
    ('password', 'demo')
) AS p(name, value)
WHERE c.protocol = 'vnc';

-- Mandatory default session recording parameters (all protocols)
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT c.connection_id, p.name, p.value
FROM guacamole_connection c
CROSS JOIN (VALUES
    ('recording-path',        '${HISTORY_PATH}/${HISTORY_UUID}'),
    ('recording-name',        'recording'),
    ('create-recording-path', 'true')
) AS p(name, value);

-- Permissions: both users may use every connection and group
INSERT INTO guacamole_connection_permission (entity_id, connection_id, permission)
SELECT e.entity_id, c.connection_id, 'READ'
FROM guacamole_entity e CROSS JOIN guacamole_connection c
WHERE e.type = 'USER' AND e.name IN ('guacadmin', 'demo');

INSERT INTO guacamole_connection_group_permission (entity_id, connection_group_id, permission)
SELECT e.entity_id, g.connection_group_id, 'READ'
FROM guacamole_entity e CROSS JOIN guacamole_connection_group g
WHERE e.type = 'USER' AND e.name IN ('guacadmin', 'demo');

-- The demo user may read and update its own account (e.g. change password)
INSERT INTO guacamole_user_permission (entity_id, affected_user_id, permission)
SELECT e.entity_id, u.user_id, p.permission
FROM guacamole_entity e
JOIN guacamole_user u ON u.entity_id = e.entity_id
CROSS JOIN (VALUES ('READ'::guacamole_object_permission_type), ('UPDATE'::guacamole_object_permission_type)) AS p(permission)
WHERE e.name = 'demo' AND e.type = 'USER';
