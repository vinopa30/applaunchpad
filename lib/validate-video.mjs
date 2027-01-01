// Measures a video with ffprobe and ffmpeg and checks it against a preset from specs.json.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { entry } from './specs.mjs';

// PATH first; Homebrew's folder for a caller whose PATH is bare.
export function toolPath(name) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch { /* not in this folder */ }
  }
  return path.join('/opt/homebrew/bin', name);
}

function run(name, args) {
  const done = spawnSync(toolPath(name), args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (done.error) throw new Error(`cannot run ${name}: ${done.error.message}`);
  if (done.status !== 0) throw new Error(`${name} failed: ${done.stderr.trim().split('\n').at(-1)}`);
  return done;
}

const ffprobeJson = (file, args) => JSON.parse(
  run('ffprobe', ['-v', 'error', ...args, '-of', 'json', path.resolve(file)]).stdout,
);

const streams = (file) => ffprobeJson(file, ['-show_format', '-show_streams']);

// "30000/1001" to frames a second.
function rate(text) {
  const [n, d] = String(text).split('/').map(Number);
  return n && d ? Math.round((n / d) * 1000) / 1000 : null;
}

// For containers that do not state a stream's bit rate: add up its packets.
function packetBits(file) {
  const { packets } = ffprobeJson(file, ['-select_streams', 'V:0', '-show_entries', 'packet=size']);
  return packets.reduce((sum, p) => sum + Number(p.size) * 8, 0);
}

// The measured facts. A fact the file does not have (no sound track, say) is null.
export function probe(file) {
  const info = streams(file);
  // a cover picture is also a "video" stream, and is not the video
  const video = info.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) throw new Error('there is no video in the file');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  // the longer of the two, so sound running past the picture still counts towards the length
  const seconds = Math.max(Number(video.duration) || 0, Number(info.format.duration) || 0);
  const bitRate = Number(video.bit_rate) || packetBits(file) / (Number(video.duration) || seconds);
  return {
    seconds,
    size: `${video.width}x${video.height}`,
    fps: rate(video.avg_frame_rate),
    videoCodec: video.codec_name,
    profile: video.profile ?? null,
    level: video.level > 0 ? (video.level / 10).toFixed(1) : null,
    videoMbps: Math.round(bitRate / 1000) / 1000,
    audioCodec: audio?.codec_name ?? null,
    audioRate: audio ? Number(audio.sample_rate) : null,
    audioChannels: audio?.channels ?? null,
    fileMB: statSync(file).size / 1e6,
    progressive: [undefined, 'unknown', 'progressive'].includes(video.field_order),
  };
}

// Integrated loudness and true peak of the first sound track. Both null when there is no sound
// track, or when it is silent (ffmpeg then reports "-inf").
export function loudness(file) {
  const none = { integratedLufs: null, truePeakDbtp: null };
  if (!streams(file).streams.some((s) => s.codec_type === 'audio')) return none;
  const { stderr } = run('ffmpeg', [
    '-hide_banner', '-nostats', '-i', path.resolve(file),
    '-map', '0:a:0', '-af', 'loudnorm=print_format=json', '-f', 'null', '-',
  ]);
  const found = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
  const integratedLufs = Number(found.input_i);
  if (!Number.isFinite(integratedLufs)) return none;
  return { integratedLufs, truePeakDbtp: Number(found.input_tp) };
}

// Sound often runs a few hundredths past the last frame; that is not a longer video.
const SECONDS_SLACK = 0.05;

// presetEntry is what preset(name, orientation) returns. A limit it does not have is not checked.
export function checkVideo(file, presetEntry) {
  const failed = (problem) => ({ file, ok: false, problems: [problem], measured: null });
  if (!existsSync(file)) return failed('the file is missing');
  let measured;
  try {
    measured = probe(file);
  } catch (err) {
    if (err.message.startsWith('cannot run ')) throw err; // a missing tool is not a bad file
    return failed(`the file cannot be read as a video (${err.message})`);
  }

  const problems = [];
  const { minSeconds, maxSeconds, size, sizes, encoding = {} } = presetEntry;
  const {
    containers, videoCodec, profile, maxLevel, progressive, minVideoMbps, maxVideoMbps, maxFps,
    audioCodec, audioSampleRates, audioChannels, maxMB,
  } = encoding;
  const has = (limit) => limit !== undefined;
  const length = Math.round(measured.seconds * 100) / 100;

  if (has(minSeconds) && measured.seconds < minSeconds - 0.001) {
    problems.push(`it is ${length} seconds long, shorter than ${minSeconds}`);
  }
  if (has(maxSeconds) && measured.seconds > maxSeconds + SECONDS_SLACK) {
    problems.push(`it is ${length} seconds long, longer than ${maxSeconds}`);
  }
  // a preset asked for without an orientation still allows only its two shapes
  const wanted = size ? [size] : Object.values(sizes ?? {});
  if (wanted.length && !wanted.includes(measured.size)) {
    problems.push(`the size is ${measured.size}, it must be ${wanted.join(' or ')}`);
  }
  if (has(maxFps) && !(measured.fps <= maxFps + 0.01)) {
    problems.push(`it runs at ${measured.fps} frames a second, the limit is ${maxFps}`);
  }
  const extension = path.extname(file).slice(1).toLowerCase();
  if (has(containers) && !containers.includes(extension)) {
    problems.push(`the file type is .${extension}, it must be ${containers.join(', ')}`);
  }
  if (has(videoCodec) && measured.videoCodec !== videoCodec) {
    problems.push(`the video codec is ${measured.videoCodec}, it must be ${videoCodec}`);
  }
  if (has(profile) && measured.profile?.toLowerCase() !== profile.toLowerCase()) {
    problems.push(`the video profile is ${measured.profile}, it must be ${profile}`);
  }
  if (has(maxLevel) && !(Number(measured.level) <= Number(maxLevel))) {
    problems.push(`the video level is ${measured.level}, the limit is level ${maxLevel}`);
  }
  if (progressive && !measured.progressive) problems.push('it is interlaced, it must be progressive');
  if (has(minVideoMbps) && measured.videoMbps < minVideoMbps) {
    problems.push(`the video bit rate is ${measured.videoMbps} Mbps, below ${minVideoMbps}`);
  }
  if (has(maxVideoMbps) && measured.videoMbps > maxVideoMbps) {
    problems.push(`the video bit rate is ${measured.videoMbps} Mbps, above ${maxVideoMbps}`);
  }
  if (has(audioCodec) && measured.audioCodec === null) {
    problems.push('there is no sound track');
  } else if (measured.audioCodec !== null) {
    if (has(audioCodec) && measured.audioCodec !== audioCodec) {
      problems.push(`the sound codec is ${measured.audioCodec}, it must be ${audioCodec}`);
    }
    if (has(audioSampleRates) && !audioSampleRates.includes(measured.audioRate)) {
      problems.push(`the sound rate is ${measured.audioRate} Hz, it must be ${audioSampleRates.join(' or ')}`);
    }
    if (has(audioChannels) && measured.audioChannels !== audioChannels) {
      const n = measured.audioChannels;
      problems.push(`it has ${n} sound channel${n === 1 ? '' : 's'}, it must have ${audioChannels}`);
    }
  }
  if (has(maxMB) && measured.fileMB > maxMB) {
    problems.push(`the file is ${measured.fileMB.toFixed(3)} MB, the limit is ${maxMB} MB`);
  }

  // the loudness target is ours, so it binds only our own cuts
  if (presetEntry.ours && measured.audioCodec !== null) {
    Object.assign(measured, loudness(file));
    const { integratedLufs: target, toleranceLu, maxTruePeakDbtp } = entry('house-loudness');
    if (measured.integratedLufs === null) {
      problems.push('the sound track is silent');
    } else {
      if (Math.abs(measured.integratedLufs - target) > toleranceLu) {
        problems.push(`the loudness is ${measured.integratedLufs} LUFS, it must be ${target} give or take ${toleranceLu}`);
      }
      if (measured.truePeakDbtp > maxTruePeakDbtp) {
        problems.push(`the true peak is ${measured.truePeakDbtp} dBTP, the limit is ${maxTruePeakDbtp}`);
      }
    }
  }
  return { file, ok: problems.length === 0, problems, measured };
}
