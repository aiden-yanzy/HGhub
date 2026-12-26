export const APP_VERSION = __APP_VERSION__;
const ua = navigator.userAgent;
export const platform = /Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) || /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1 ? "ios" : /Macintosh|Mac OS X/i.test(ua) ? "macos" : /Linux/i.test(ua) ? "linux" : "windows";
export const isMobile = platform === "android" || platform === "ios";
const tvUserAgent = /Android TV|Google TV|SmartTV|MiTV|MIBOX|BRAVIA|NVIDIA SHIELD|AFT[A-Z0-9]{3,}/i.test(ua);
const forcedTvMode = (() => {
  try {
    return /[?&]tv=1(?:&|$)/.test(location.search) || localStorage.getItem("hghub.tv") === "1";
  } catch {
    return false;
  }
})();
const largeAndroidScreen = platform === "android" && Math.min(screen.width, screen.height) >= 720 && Math.max(window.innerWidth, window.innerHeight) >= 1280;
/** Android TV / Google TV set-top boxes have a very different input model from phones. */
export const isTv = platform === "android" && (forcedTvMode || tvUserAgent || largeAndroidScreen);
