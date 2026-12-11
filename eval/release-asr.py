"""Compare fixed synthetic fixtures using OpenRouter. No application config or meeting reads.

Run: mise exec -- python3 -I eval/release-asr.py <phase-3-synthetic-testset> <new-output-directory>
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
from score import S2T, speaker_score, text_score

FIXTURES = {
    'meeting.mp3': ('48157542d85e2f38fb150fef7a8f6e52b74a6d7078fd29f4a2f0a12fada9b6d5', 1),
    'meeting-hard.mp3': ('f85c725255829189d6d66614b098c587833f5b88f74b4a3e192ebeefbc69233b', 1.15),
}
# Source durations in the Phase 3 synthetic fixture. Verified against l<n>.wav by ffprobe.
ROUTES = [
    ('microsoft/mai-transcribe-2.5', 'azure', True),
    ('microsoft/mai-transcribe-2', 'azure', True),
    ('nvidia/nemotron-3.5-transcribe', 'deepinfra/bf16', True),
    ('cohere/transcribe-2', 'cohere', False),
]
TOKEN = re.compile(r'[\u3400-\u9fff]|[a-z0-9]+', re.I)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def distance(ref, hyp):
    row = list(range(len(hyp) + 1))
    for i, a in enumerate(ref, 1):
        next_row = [i]
        for j, b in enumerate(hyp, 1):
            next_row.append(min(row[j] + 1, next_row[-1] + 1, row[j - 1] + (a != b)))
        row = next_row
    return row[-1] / len(ref) if ref else None


def streams(text):
    text = ''.join(S2T.get(c, c) for c in unicodedata.normalize('NFKC', text).lower())
    mixed = TOKEN.findall(text)
    return {'cer': list(''.join(mixed)), 'wer_en': [t for t in mixed if t.isascii()], 'mer': mixed}


def run(source, output):
    import subprocess
    approved = {}
    for name, (expected, tempo) in FIXTURES.items():
        audio = (source / name).read_bytes()
        if hashlib.sha256(audio).hexdigest() != expected:
            raise SystemExit(f'{name}: unapproved fixture hash')
        approved[name] = (base64.b64encode(audio).decode(), tempo)
    voices, refs = zip(*(line.split('\t', 1) for line in Path(__file__).with_name('lines.tsv').read_text().splitlines()))
    durs = [float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(source / f'l{i + 1}.wav')])) for i in range(len(voices))]
    target = streams(' '.join(refs))
    key = os.environ.get('OPENROUTER_API_KEY') or (Path.home() / '.config/openrouter/key').read_text().strip()
    opener = urllib.request.build_opener(NoRedirect())
    os.umask(0o077)
    output.mkdir(mode=0o700)
    with (output / 'results.jsonl').open('x') as results:
        for sample in range(1, 6):
            for name, (audio, tempo) in approved.items():
                for model, route, zdr in ROUTES:
                    provider = {'only': [route], 'allow_fallbacks': False, 'zdr': zdr}
                    if route == 'azure':
                        provider['options'] = {'azure': {'diarization': {'enabled': True}}}
                    body = {'model': model, 'language': 'zh', 'response_format': 'verbose_json',
                            'timestamp_granularities': ['segment', 'word'], 'provider': provider,
                            'input_audio': {'data': audio, 'format': 'mp3'}}
                    req = urllib.request.Request('https://openrouter.ai/api/v1/audio/transcriptions', json.dumps(body).encode(),
                                                 {'Authorization': f'Bearer {key}', 'Content-Type': 'application/json'})
                    start = time.monotonic()
                    row = {'model': model, 'route': route, 'zdr': zdr, 'audio': name, 'sample': sample}
                    try:
                        with opener.open(req, timeout=15) as res:
                            reply = json.load(res)
                        words, segments = reply.get('words') or [], reply.get('segments') or []
                        text = reply.get('text') or ' '.join(s['text'] for s in segments)
                        if not text.strip():
                            raise ValueError('empty transcript')
                        usage = reply.get('usage') or {}
                        def timings(items):
                            return [s for s in items if isinstance(s.get('start'), (int, float)) and isinstance(s.get('end'), (int, float)) and 0 <= s['start'] <= s['end'] <= sum(durs) / tempo + 1]
                        timed_words, timed_segments = timings(words), timings(segments)
                        labeled = [s for s in timed_words if s.get('speaker') is not None] or [s for s in timed_segments if s.get('speaker') is not None]
                        hyp = streams(text)
                        row.update(status='PASS', cost_usd=usage.get('cost'), billed_seconds=usage.get('seconds'),
                                   metrics={k: distance(v, hyp[k]) for k, v in target.items()},
                                   terms=text_score(text, refs), speaker=speaker_score(labeled, voices, durs, tempo) if labeled else None,
                                   words=[len(timed_words), len(words)], segments=[len(timed_segments), len(segments)], text=text)
                    except urllib.error.HTTPError as e:
                        row.update(status='FAIL', http_status=e.code)
                    except (OSError, ValueError, TypeError, KeyError) as e:
                        row.update(status='FAIL', error=type(e).__name__)
                    row['ms'] = round(1000 * (time.monotonic() - start))
                    print(json.dumps(row, ensure_ascii=False), file=results, flush=True)
                    print(f'{sample} {name} {model} {row["status"]} {row.get("http_status", "")}', flush=True)


if __name__ == '__main__':
    run(Path(sys.argv[1]), Path(sys.argv[2]))
