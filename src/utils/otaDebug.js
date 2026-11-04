// Internal/QA helper — formats the running update's publish timestamp (NZ
// time) so a couple of screens can show "Last OTA update: ..." as a quick,
// no-tooling way to confirm an `eas update` actually reached a device.
export const formatOtaTimestamp = (date) => {
  if (!date) return null;
  try {
    return new Intl.DateTimeFormat("en-NZ", {
      timeZone: "Pacific/Auckland",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString();
  }
};
