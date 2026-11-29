













export const APP_VERSION = "2.0.2";





export function extensionDownloadUrl(version = APP_VERSION): string {
  return `https://github.com/totec448-spec/chat-on-steroids/releases/download/v${encodeURIComponent(version)}/Chat-On-Steroids-Extension.zip`;
}



























export const BRIDGE_PROTOCOL = 9;
