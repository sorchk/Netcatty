export type WebDownloadPane = {
  connection?: {
    isLocal?: boolean;
    currentPath?: string;
  } | null;
} | null | undefined;

/**
 * Web mode has no native save dialogs, so remote downloads are written into
 * the local SFTP pane's current directory.
 */
export function resolveWebLocalDownloadDirectory(
  leftPane: WebDownloadPane,
  rightPane: WebDownloadPane,
): string | null {
  const localPane = leftPane?.connection?.isLocal
    ? leftPane
    : rightPane?.connection?.isLocal
      ? rightPane
      : null;
  const directory = localPane?.connection?.currentPath;
  return typeof directory === 'string' && directory.length > 0 ? directory : null;
}
