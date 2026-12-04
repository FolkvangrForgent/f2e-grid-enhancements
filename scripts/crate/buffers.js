// Call inside callWasm. Views are made after each call that can grow memory, which detaches earlier ones. values is an array
// or a Float64Array.
export function writeInput(exports, values) {
	const pointer = exports.input_buffer(values.length);
	new Float64Array(exports.memory.buffer, pointer, values.length).set(values);
}

// As writeInput, for an upload made of parts in order: single numbers (counts), Encoders, and arrays or typed arrays of
// numbers, copied straight into the input buffer without joining them first.
export function writeInputParts(exports, parts) {
	let length = 0;
	for (const part of parts) {
		length += typeof part === 'number' ? 1 : part.length;
	}
	const pointer = exports.input_buffer(length);
	const input = new Float64Array(exports.memory.buffer, pointer, length);
	let offset = 0;
	for (const part of parts) {
		if (typeof part === 'number') {
			input[offset++] = part;
		} else {
			input.set(part instanceof Encoder ? part.encoded() : part, offset);
			offset += part.length;
		}
	}
}

export const readOutput = (exports, length) => new Float64Array(exports.memory.buffer, exports.output_buffer(), length);

const INITIAL_ENCODER_CAPACITY = 1024;

// Collects f64s for an upload into a Float64Array that doubles as it fills: lists are a count then the values, paths a count
// then each path's point count and its coordinates.
export class Encoder {
	#values = new Float64Array(INITIAL_ENCODER_CAPACITY);
	length = 0;

	#reserve(count) {
		if (this.length + count <= this.#values.length) {
			return;
		}
		let capacity = this.#values.length * 2;
		while (capacity < this.length + count) {
			capacity *= 2;
		}
		const grown = new Float64Array(capacity);
		grown.set(this.#values.subarray(0, this.length));
		this.#values = grown;
	}

	push(...values) {
		this.#reserve(values.length);
		for (let index = 0; index < values.length; index++) {
			this.#values[this.length++] = values[index];
		}
	}

	list(values) {
		this.#reserve(values.length + 1);
		this.#values[this.length++] = values.length;
		for (let index = 0; index < values.length; index++) {
			this.#values[this.length++] = values[index];
		}
	}

	paths(paths) {
		this.#reserve(1);
		this.#values[this.length++] = paths.length;
		for (const path of paths) {
			this.#reserve(path.length + 1);
			this.#values[this.length++] = path.length / 2;
			for (let index = 0; index < path.length; index++) {
				this.#values[this.length++] = path[index];
			}
		}
	}

	// A view of what has been written, valid until the next write.
	encoded() {
		return this.#values.subarray(0, this.length);
	}
}
