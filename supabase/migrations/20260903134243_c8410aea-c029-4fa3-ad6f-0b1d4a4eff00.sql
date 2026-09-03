REVOKE ALL ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_access_warehouse(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_staff_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_warehouse(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_staff_id() TO authenticated, service_role;