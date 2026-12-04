/** Where this browser keeps the owner's theme override ("dark" or "light"; none means follow the system). */
export const THEME_STORAGE_KEY = "sf-theme";

/**
 * Runs in `<head>` before the page paints, so a stored override never flashes
 * the system theme first. Plain values only: the root layout (a server
 * component) renders it. Keep it in step with `useThemePreference` (theme.ts).
 */
export const THEME_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}catch(e){}`;
