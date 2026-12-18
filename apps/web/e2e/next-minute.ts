/**
 * The next whole minute at least 15 s away, in this machine's time zone (the
 * server's too): for a schedule whose run the test waits for on the real clock.
 */
export function nextMinute(): { date: string; time: string } {
  const at = new Date(Date.now() + 15_000);
  at.setSeconds(0, 0);
  at.setMinutes(at.getMinutes() + 1);
  const two = (value: number) => String(value).padStart(2, "0");
  return { date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, time: `${two(at.getHours())}:${two(at.getMinutes())}` };
}
