// Shell command runner — yt-dlp / ffmpeg ke liye helper
const { spawn } = require("child_process");

/**
 * Run a command, stream stdout/stderr line-by-line.
 * @param {string} bin  - executable path
 * @param {string[]} args
 * @param {{ onLine?: (line: string) => void, cwd?: string }} [opts]
 * @returns {Promise<void>}
 */
function run(bin, args = [], opts = {}) {
    return new Promise((resolve, reject) => {
        // cwd: renderer relative file names (ass=clip_1.ass, clip_1.mp4) isi folder me dhoondta/banata hai
        const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], cwd: opts.cwd || undefined });
        const onLine = opts.onLine || (() => { });

        let buf = "";
        const tail = []; // aakhri output lines — fail hone par asli wajah error me jodne ke liye
        const handleChunk = (chunk) => {
            buf += chunk.toString();
            const lines = buf.split(/\r?\n/);
            buf = lines.pop(); // incomplete last line
            for (const line of lines) {
                if (line.trim()) {
                    tail.push(line.trim());
                    if (tail.length > 12) tail.shift();
                    onLine(line);
                }
            }
        };

        proc.stdout.on("data", handleChunk);
        proc.stderr.on("data", handleChunk);

        proc.on("error", (err) => reject(new Error(`Failed to start "${bin}": ${err.message}`)));
        proc.on("close", (code) => {
            if (code === 0) resolve();
            else {
                if (buf.trim()) tail.push(buf.trim());
                const detail = tail.slice(-12).join(" | ").slice(0, 800);
                reject(new Error(`"${bin}" exited with code ${code}${detail ? `. Output: ${detail}` : ""}`));
            }
        });
    });
}

/**
 * Run a command and return its combined stdout as a string.
 * @param {string} bin
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function capture(bin, args = []) {
    return new Promise((resolve, reject) => {
        const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        let err = "";
        proc.stdout.on("data", (d) => { out += d.toString(); });
        proc.stderr.on("data", (d) => { err += d.toString(); });
        proc.on("error", (e) => reject(new Error(`Failed to start "${bin}": ${e.message}`)));
        proc.on("close", (code) => {
            if (code === 0) resolve(out);
            else reject(new Error(`"${bin}" exited with code ${code}. stderr: ${err.slice(0, 500)}`));
        });
    });
}

module.exports = { run, capture };