import * as rawBindings from 'rusty-chromaprint-wasm/dist/rusty_chromaprint_wasm_bg.js';
import wasmUrl from 'rusty-chromaprint-wasm/dist/rusty_chromaprint_wasm_bg.wasm?url';

// The package's subpath types describe low-level WASM exports instead of its JS glue.
const bindings = rawBindings as unknown as typeof import('rusty-chromaprint-wasm') & { __wbg_set_wasm(exports: WebAssembly.Exports): void };
let ready: Promise<typeof bindings> | undefined;
/** Explicit loading avoids the package's bundler-only static WASM import. */
export function chromaprint(): Promise<typeof bindings> {
	return ready ??= (async () => {
		const response = await fetch(wasmUrl);
		if (!response.ok) throw new Error('Could not load audio fingerprinting.');
		const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), { './rusty_chromaprint_wasm_bg.js': bindings });
		bindings.__wbg_set_wasm(instance.exports);
		(instance.exports.__wbindgen_start as () => void)();
		return bindings;
	})();
}
