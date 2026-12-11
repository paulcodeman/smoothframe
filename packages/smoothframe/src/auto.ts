import { SmoothFrame } from "./index";
Object.assign(globalThis, { SmoothFrame });
if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", () => SmoothFrame.init(), {
    once: true,
  });
else SmoothFrame.init();
