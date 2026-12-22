const PERMISSION_PATTERN = /^[A-Za-z0-9*._:-]+$/;
const MAX_PERMISSIONS = 32;
const MAX_PERMISSION_LENGTH = 80;

export function parsePermissionList(value: string) {
  return Object.freeze(
    [
      ...new Set(
        value
          .split(",")
          .map((permission) => permission.trim())
          .filter(Boolean),
      ),
    ].sort(),
  );
}

export function validatePermissionList(value: string) {
  const permissions = parsePermissionList(value);
  if (permissions.length > MAX_PERMISSIONS) {
    return `Use ${MAX_PERMISSIONS} permissions or fewer.`;
  }
  if (permissions.some((permission) => permission.length > MAX_PERMISSION_LENGTH)) {
    return `Each permission must be ${MAX_PERMISSION_LENGTH} characters or fewer.`;
  }
  if (permissions.some((permission) => !PERMISSION_PATTERN.test(permission))) {
    return "Use letters, numbers, *, ., _, :, or - only.";
  }
  return true;
}
