import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/noto-sans-sc/wght.css";
import "@fontsource-variable/noto-serif-sc/wght.css";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import App from "./App";
import { applyTheme, loadTheme } from "./preferences";
import { applyTypography, loadTypography } from "./editorPrefs";

applyTheme(loadTheme());
applyTypography(loadTypography());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);