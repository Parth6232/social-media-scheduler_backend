// Pura pipeline: download -> transcribe -> best moments -> (facecam) -> render 3 clips.
// Heavy kaam hai (local CPU), isliye ek time par sirf ek job chalta hai (queue).
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { pipeline } = require("stream/promises");
const cfg = require("../../config/shortsConfig");
const ShortJob = require("../../models/ShortJob");
const MusicTrack = require("../../models/MusicTrack");
const { prepareSource } = require("./downloader");
const { getTranscript } = require("./transcriber");
const { pickMoments } = require("./momentPicker");
const { pickMomentsFast } = require("./fastPicker");

// Fast mode (default ON): Whisper skip, Gemini audio + energy se best moments. Band karne ke liye SHORTS_FAST_MODE=false
const FAST = process.env.SHORTS_FAST_MODE !== "false";
const { detectFace } = require("./facecam");
const { renderClip } = require("./renderer");
const { friendlyMessage } = require("../../utils/errorHandler");

const jobDirOf = (id) => path.join(cfg.JOBS_DIR, String(id));

const queue = [];
let running = false;

function enqueue(jobId) {
    queue.push(String(jobId));
    pump();
}

async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
        const id = queue.shift();
        try {
            await runJob(id);
        } catch (e) {
            console.error("[Shorts] Job failed", id, e.stack);
            const friendly = friendlyMessage(e);
            await ShortJob.updateOne(
                { _id: id },
                {
                    $set: {
                        status: "failed",
                        stage: "Failed",
                        error: friendly.message,
                        errorDetail: e.message,
                    },
                }
            );
        }
    }
    running = false;
}

function reporter(jobId) {
    let last = -10;
    return async (status, progress, stage) => {
        const p = Math.round(progress);
        if (status === "keep" || Math.abs(p - last) < 2) return;
        last = p;
        await ShortJob.updateOne({ _id: jobId }, { $set: { status, progress: p, stage } });
    };
}

async function downloadMusic(trackId, userId, dir) {
    const track = await MusicTrack.findById(trackId);
    if (!track || (track.userId && String(track.userId) !== String(userId))) {
        throw new Error("Music track nahi mila");
    }
    const file = path.join(dir, "music.mp3");
    const res = await axios.get(track.url, { responseType: "stream" });
    await pipeline(res.data, fs.createWriteStream(file));
    return file;
}

async function runJob(jobId) {
    const job = await ShortJob.findById(jobId);
    if (!job) return;
    const opts = job.options || {};
    const jobDir = jobDirOf(jobId);
    const outDir = path.join(jobDir, "out");
    fs.mkdirSync(outDir, { recursive: true });
    const report = reporter(jobId);
    await ShortJob.updateOne({ _id: jobId }, { $set: { error: null, clips: [] } });

    // Timestamp range (lambi video ya user ne hissa chuna ho)
    const range = opts.rangeStartSec != null && opts.rangeEndSec != null ? { start: opts.rangeStartSec, end: opts.rangeEndSec } : null;

    // 1) Download
    await report("downloading", 3, range ? "Chuna hua hissa download ho raha hai" : "Video download ho rahi hai");
    const src = await prepareSource(job.videoId, (p) => report("downloading", 3 + p * 30, range ? "Chuna hua hissa download ho raha hai" : "Video download ho rahi hai"), range);

    let transcript;
    let moments;
    const prev = await ShortJob.find({ userId: job.userId, videoId: job.videoId, status: "done", _id: { $ne: job._id } }).select("clips");
    const history = prev.flatMap((j) => j.clips.map((c) => ({ start: c.start - src.absOffset, end: c.end - src.absOffset })));

    if (FAST) {
        // 2+3) Whisper ke bina: Gemini audio sunkar best 30-40s moments chunta hai (fallback: energy)
        await report("analyzing", 40, "AI best moments dhoondh raha hai");
        transcript = { segments: [] }; // captions fast mode me off
        const r = await pickMomentsFast({
            dir: src.workDir,
            videoPath: src.videoPath,
            audioPath: src.audioPath,
            duration: src.workDuration,
            videoTitle: job.videoTitle,
            history,
        });
        moments = r.moments;
        if (r.transcript) transcript = r.transcript; // Groq transcript mila to captions bhi aayenge
        if (r.warning) await ShortJob.updateOne({ _id: jobId }, { $set: { warning: r.warning } });
    } else {
        // 2) Transcript (Whisper)
        await report("transcribing", 34, "Transcript ban raha hai (Whisper)");
        transcript = await getTranscript(src.workDir, src.audioPath, (p) => report("transcribing", 34 + p * 20, "Transcript ban raha hai (Whisper)"));

        // 3) Best moments (Gemini)
        await report("analyzing", 56, "AI best moments dhoondh raha hai");
        const picked = await pickMoments({
            transcript,
            videoDuration: src.workDuration,
            videoTitle: job.videoTitle,
            minSec: opts.minSec,
            maxSec: opts.maxSec,
            history,
        });
        moments = picked.moments;
        if (picked.warning) await ShortJob.updateOne({ _id: jobId }, { $set: { warning: picked.warning } });
    }

    // Audio files
    let musicFile = null;
    if (opts.musicTrackId) musicFile = await downloadMusic(opts.musicTrackId, job.userId, jobDir);
    const voiceFile = opts.voiceoverFile ? path.join(jobDir, opts.voiceoverFile) : null;

    // 4) Render har clip
    const isDirectUpload = job.sourceUrl === "uploaded_file" || job.channelTitle === "Uploaded Video";
    const credit = isDirectUpload ? "" : `Credit: ${job.channelTitle}`;
    for (let i = 0; i < moments.length; i++) {
        const m = moments[i];
        const base = 62 + (i / moments.length) * 36;
        await report("rendering", base, `Clip ${i + 1}/${moments.length} ban rahi hai`);

        let face = null;
        if (opts.facecamCrop) face = await detectFace(src.videoPath, m.start + src.renderOffset, m.end + src.renderOffset, outDir, i + 1);

        const r = await renderClip({
            sourceVideo: src.videoPath,
            meta: src.meta,
            clip: m,
            outDir,
            index: i + 1,
            options: opts,
            credit,
            transcript,
            musicFile,
            voiceFile: voiceFile && fs.existsSync(voiceFile) ? voiceFile : null,
            face,
            timeOffset: src.renderOffset,
        });

        await ShortJob.updateOne(
            { _id: jobId },
            {
                $push: {
                    clips: {
                        index: i + 1,
                        // original video ke hisaab se time (range ho to offset jodkar)
                        start: Math.round((m.start + src.absOffset) * 10) / 10,
                        end: Math.round((m.end + src.absOffset) * 10) / 10,
                        duration: Math.round((m.end - m.start) * 10) / 10,
                        title: m.title,
                        reason: m.reason,
                        layout: r.layout,
                        file: r.file,
                        thumb: r.thumb,
                        sizeBytes: r.sizeBytes,
                    },
                },
            }
        );
    }

    if (musicFile) fs.rmSync(musicFile, { force: true });
    await ShortJob.updateOne({ _id: jobId }, { $set: { status: "done", progress: 100, stage: "Ho gaya!" } });
}

// Server restart hone par adhoora job hamesha ke liye "processing" na dikhe
async function recoverStaleJobs() {
    await ShortJob.updateMany(
        { status: { $in: ["queued", "downloading", "transcribing", "analyzing", "rendering"] } },
        { $set: { status: "failed", stage: "Fail ho gaya", error: "Server restart hua, dobara generate karo" } }
    );
}

// Purani cache / purane job files delete (disk bharne se bachne ke liye)
function cleanupOld() {
    const sweep = (dir, maxAgeMs) => {
        if (!fs.existsSync(dir)) return;
        for (const name of fs.readdirSync(dir)) {
            const p = path.join(dir, name);
            try {
                if (Date.now() - fs.statSync(p).mtimeMs > maxAgeMs) fs.rmSync(p, { recursive: true, force: true });
            } catch { /* ignore */ }
        }
    };
    sweep(cfg.CACHE_DIR, cfg.CACHE_HOURS * 3600 * 1000);
    sweep(cfg.JOBS_DIR, cfg.KEEP_JOB_DAYS * 24 * 3600 * 1000);
}

function startShortsMaintenance() {
    fs.mkdirSync(cfg.CACHE_DIR, { recursive: true });
    fs.mkdirSync(cfg.JOBS_DIR, { recursive: true });
    recoverStaleJobs().catch((e) => console.error("[Shorts] recover fail:", e.message));
    cleanupOld();
    setInterval(cleanupOld, 60 * 60 * 1000).unref();
}

module.exports = { enqueue, jobDirOf, startShortsMaintenance };