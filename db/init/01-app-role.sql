-- Rol de aplicación: NO superusuario => sujeto a RLS
CREATE ROLE app_user LOGIN PASSWORD 'app_password' CREATEDB;

-- La DB 'signnow' ya fue creada por POSTGRES_DB; transferir propiedad
ALTER DATABASE signnow OWNER TO app_user;

-- DB de test
CREATE DATABASE signnow_test OWNER app_user;

-- En cada DB, app_user debe ser dueño del schema public para correr migraciones
\connect signnow
ALTER SCHEMA public OWNER TO app_user;
GRANT ALL ON SCHEMA public TO app_user;

\connect signnow_test
ALTER SCHEMA public OWNER TO app_user;
GRANT ALL ON SCHEMA public TO app_user;
