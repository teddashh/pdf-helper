interface Window {
  I18N: {
    getLang(): "zh" | "en"
    setLang(lang: string): void
    t(key: string, params?: object): string
    tFor(lang: string, key: string, params?: object): string
    applyStatic(root?: Document | Element): void
  }
  DocEditor: { open(tool: object, incoming?: Promise<object>): void, close(): void }
}

interface Document {
  getElementById(id: "picker" | "ed-name" | "ed-colour" | "ed-size" | "ed-image-picker" | "ed-picker" | "suite-q"): HTMLInputElement
  getElementById(id: "run" | "ed-apply" | "ed-prev" | "ed-next"): HTMLButtonElement
  getElementById(id: "back"): HTMLAnchorElement
}

interface Window {
  pdfCatalogue: Promise<object | void>
  DocResults: {
    watchJobs(render: (job: object) => string, include?: (job: {tool: string}) => boolean): () => Promise<void>
    wireUploads(consume: (files: File[], id: string, signal: AbortSignal) => Promise<void>, ready: () => boolean): {
      enqueue(files: File[], id?: string): Promise<void>
      submit(payload: object, refreshJobs: () => Promise<void>, pad?: HTMLCanvasElement): Promise<void>
      update(): void
      reset(): void
    }
    files(job: object, escape: (value: string) => string): string
    wire(catalogue: object, studio?: { button: HTMLButtonElement, compose(signal: AbortSignal): Promise<Blob>, leave(): void }): void
  }
}
