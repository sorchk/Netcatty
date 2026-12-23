export function isWebMode(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as unknown as { __NETCATTY_WEB__?: boolean }).__NETCATTY_WEB__ ===
      true
  );
}
