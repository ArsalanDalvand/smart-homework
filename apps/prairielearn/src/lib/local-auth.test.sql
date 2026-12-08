-- BLOCK install_password_failure
CREATE FUNCTION test_reject_local_password() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Test password insertion failure';
END;
$$;
CREATE TRIGGER test_reject_local_password BEFORE INSERT ON user_passwords
FOR EACH ROW EXECUTE FUNCTION test_reject_local_password();

-- BLOCK remove_password_failure
DROP TRIGGER test_reject_local_password ON user_passwords;
DROP FUNCTION test_reject_local_password();
