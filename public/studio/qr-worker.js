// jsQR 1.4.0 is loaded only for an explicit separator scan, from this origin.
globalThis.importScripts("vendor/jsQR.js");
globalThis.onmessage = ({data:{pixels,width,height,expected}})=>{
  const code = globalThis.jsQR(pixels,width,height);
  // No QR contents or URLs cross back to the UI.
  globalThis.postMessage(code?.data===expected);
};
