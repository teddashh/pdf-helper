import {assemble} from "./engine.mjs";

// One worker per export. Only the referenced files and page instructions cross over.
globalThis.onmessage = async ({data:{sources,pages,layout}}) => {
  try {
    const bytes = await assemble(sources,pages,layout);
    globalThis.postMessage(bytes,{transfer:[bytes.buffer]});
  } catch (error) {
    globalThis.postMessage(error.message==="layers" ? "layers" : null);
  }
};
