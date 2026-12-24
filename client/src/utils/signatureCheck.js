// Decides whether a picture looks like a handwritten signature: thin strokes of one ink on plain, light paper.
// It cannot tell whose signature it is, and neatly written words pass too.
export const SIGNATURE_CHECK_SIZE = 360;

const TILE = 18;
// Half the width of the thickest stroke, compared with the length of the whole signature.
const MAX_BLOB = 0.04;
const luminance = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

const REASONS = {
    empty: "No signature found in that image. Use dark ink on a plain white background.",
    background: "That doesn't look like a signature. Use a picture showing only your signature on plain white paper, cropped close.",
    shape: "That looks like a picture or logo, not a signature. Upload an image of your handwritten signature.",
    text: "That looks like a page of text or several drawings. Crop the image so only your signature shows.",
};
const reject = (code, stats) => ({ ok: false, code, reason: REASONS[code], stats });

// Brightness of the paper around each point, so shadows in a phone photo are not taken for ink.
function paperTiles(light, width, height) {
    const columns = Math.ceil(width / TILE);
    const rows = Math.ceil(height / TILE);
    const tiles = new Float32Array(columns * rows);
    for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
            const values = [];
            for (let y = row * TILE; y < Math.min(height, (row + 1) * TILE); y += 1) {
                for (let x = column * TILE; x < Math.min(width, (column + 1) * TILE); x += 1) values.push(light[y * width + x]);
            }
            values.sort((a, b) => a - b);
            tiles[row * columns + column] = values[Math.floor(values.length * 0.85)];
        }
    }
    return { tiles, columns };
}

// Radius of the largest solid blob in a mask, in pixels (distance to the nearest empty pixel).
function thickest(mask, width, height) {
    const distance = new Uint16Array(width * height);
    let largest = 0;
    const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : distance[y * width + x]);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            if (mask[y * width + x]) distance[y * width + x] = 1 + Math.min(at(x - 1, y), at(x, y - 1), at(x - 1, y - 1), at(x + 1, y - 1));
        }
    }
    for (let y = height - 1; y >= 0; y -= 1) {
        for (let x = width - 1; x >= 0; x -= 1) {
            const i = y * width + x;
            if (!mask[i]) continue;
            distance[i] = Math.min(distance[i], 1 + Math.min(at(x + 1, y), at(x, y + 1), at(x + 1, y + 1), at(x - 1, y + 1)));
            largest = Math.max(largest, distance[i]);
        }
    }
    return largest;
}

/** data: RGBA bytes already drawn over white. */
export function checkSignaturePixels(data, width, height) {
    const total = width * height;
    const light = new Float32Array(total);
    for (let i = 0; i < total; i += 1) light[i] = luminance(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);

    const { tiles, columns } = paperTiles(light, width, height);
    const sorted = Float32Array.from(tiles).sort();
    const paper = sorted[Math.floor(sorted.length / 2)];
    let unevenTiles = 0;
    for (const value of tiles) if (Math.abs(value - paper) > paper * 0.3) unevenTiles += 1;

    // Ink is clearly darker than the paper around it. "Grey" is neither paper nor ink.
    const ink = new Uint8Array(total);
    const solid = new Uint8Array(total);
    let grey = 0;
    let inkCount = 0;
    let paperColor = 0;
    let paperCount = 0;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const i = y * width + x;
            const local = Math.max(tiles[Math.floor(y / TILE) * columns + Math.floor(x / TILE)], paper * 0.7);
            const drop = (local - light[i]) / local;
            if (drop > 0.2 || light[i] < paper * 0.62) solid[i] = 1;
            if (drop > 0.2) { ink[i] = 1; inkCount += 1; }
            else if (drop > 0.07) grey += 1;
            else {
                paperCount += 1;
                paperColor += Math.max(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) - Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
            }
        }
    }

    // Group touching ink into pieces and ignore specks.
    const seen = new Uint8Array(total);
    let pieces = 0;
    let area = 0;
    let edge = 0;
    let left = width, right = 0, top = height, bottom = 0;
    const colors = [];
    for (let start = 0; start < total; start += 1) {
        if (!ink[start] || seen[start]) continue;
        const stack = [start];
        const piece = [];
        seen[start] = 1;
        while (stack.length) {
            const i = stack.pop();
            piece.push(i);
            const x = i % width;
            const y = (i - x) / width;
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    const nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                    const next = ny * width + nx;
                    if (ink[next] && !seen[next]) { seen[next] = 1; stack.push(next); }
                }
            }
        }
        if (piece.length < 8) continue;
        pieces += 1;
        area += piece.length;
        for (const i of piece) {
            const x = i % width;
            const y = (i - x) / width;
            left = Math.min(left, x); right = Math.max(right, x);
            top = Math.min(top, y); bottom = Math.max(bottom, y);
            if (x === 0 || y === 0 || x === width - 1 || y === height - 1 || !ink[i - 1] || !ink[i + 1] || !ink[i - width] || !ink[i + width]) edge += 1;
            if (light[i] < paper * 0.6) colors.push(i);
        }
    }

    const inkWidth = Math.max(0, right - left + 1);
    const inkHeight = Math.max(0, bottom - top + 1);
    const longSide = Math.max(inkWidth, inkHeight);
    // Mean ink colour, then how far the ink strays from it: a pen has one colour, a picture has many.
    let colorSpread = 0;
    if (colors.length) {
        const chroma = colors.map((i) => [data[i * 4] - light[i], data[i * 4 + 2] - light[i]]);
        const mean = chroma.reduce((sum, c) => [sum[0] + c[0] / chroma.length, sum[1] + c[1] / chroma.length], [0, 0]);
        colorSpread = chroma.reduce((sum, c) => sum + Math.hypot(c[0] - mean[0], c[1] - mean[1]), 0) / chroma.length;
    }
    const stats = {
        paper: Math.round(paper),
        uneven: unevenTiles / tiles.length,
        grey: grey / total,
        ink: inkCount / total,
        paperColor: paperCount ? paperColor / paperCount : 255,
        pieces,
        stroke: edge ? (2 * area) / edge / Math.max(1, longSide) : 0,
        fill: area / Math.max(1, inkWidth * inkHeight),
        blob: thickest(solid, width, height) / Math.max(1, longSide),
        inkWidth, inkHeight, colorSpread,
    };

    if (paper < 90 || stats.uneven > 0.2 || stats.grey > 0.25 || stats.paperColor > 60) return reject("background", stats);
    if (area < 40 || longSide < 40) return reject("empty", stats);
    if (stats.ink > 0.35 || stats.blob > MAX_BLOB || stats.fill > 0.55 || stats.colorSpread > 22) return reject("shape", stats);
    if (inkHeight < inkWidth * 0.04 || inkHeight > inkWidth * 2.5) return reject("shape", stats);
    if (pieces > 45) return reject("text", stats);
    return { ok: true, stats };
}

function draw(image, longSide, background) {
    const scale = Math.min(1, longSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (background) {
        context.fillStyle = background;
        context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
}

const byteSize = (dataUrl) => Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);

// Largest version that fits. PNG first when the original may be transparent, then JPEG on white.
function shrink(image, keepTransparency, maxBytes) {
    if (keepTransparency) {
        for (const side of [1200, 800, 500]) {
            const png = draw(image, side).toDataURL("image/png");
            if (byteSize(png) <= maxBytes) return png;
        }
    }
    for (const [side, quality] of [[1200, 0.9], [1200, 0.75], [900, 0.75], [600, 0.7]]) {
        const jpeg = draw(image, side, "#fff").toDataURL("image/jpeg", quality);
        if (byteSize(jpeg) <= maxBytes) return jpeg;
    }
    return "";
}

/**
 * Checks a chosen file and returns the picture to save. A small PNG or JPEG is kept exactly as it is;
 * anything larger, or in another format the browser can open, is converted to fit maxBytes.
 */
export async function prepareSignature(file, maxBytes) {
    const address = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = address;
        await image.decode();
        const canvas = draw(image, SIGNATURE_CHECK_SIZE, "#fff");
        const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        const result = checkSignaturePixels(pixels, canvas.width, canvas.height);
        if (!result.ok) return result;

        if (["image/png", "image/jpeg"].includes(file.type) && file.size <= maxBytes) {
            const source = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(file);
            });
            return { ok: true, source };
        }
        const source = shrink(image, file.type !== "image/jpeg", maxBytes);
        return source ? { ok: true, source } : { ok: false, reason: "That image is too detailed to save. Crop it closer to your signature." };
    } finally { URL.revokeObjectURL(address); }
}
