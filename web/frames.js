"use strict";

// toBlob snapshots the pixels at call time. Only this promise receives the result.
// No callback ever writes to the selected frame or back into the canvas.
const AnimateFXFrames = {
    encode(canvas) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => {
                if (blob?.size && blob.type === "image/png") resolve(blob);
                else reject(new Error("PNG encoding failed"));
            }, "image/png");
        });
    },

    async load(source) {
        const url = URL.createObjectURL(await source);
        try {
            return await new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error("Не удалось открыть кадр"));
                img.src = url;
            });
        } finally {
            URL.revokeObjectURL(url);
        }
    },

    // Compare bytes only on equal sizes. Never infer server provenance from a draft ID.
    async match(blob, candidates) {
        let bytes;
        for (const [other, index] of candidates) {
            if (other === blob) return index;
            if (other.size !== blob.size) continue;
            bytes ??= new Uint8Array(await blob.arrayBuffer());
            const data = new Uint8Array(await other.arrayBuffer());
            if (bytes.every((value, i) => value === data[i])) return index;
        }
        return null;
    }
};
