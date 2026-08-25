-- `private.is_member_path` wird aus den Storage-Policies heraus von der Rolle
-- `authenticated` aufgerufen und braucht dieselben Rechte wie `private.is_member`.
-- Der pauschale `revoke ... from public` aus der vorigen Migration hatte auch
-- diese Rolle getroffen; die Policy scheiterte dann mit 42501 statt zu pruefen.
grant execute on function private.is_member_path(text) to authenticated, service_role;
