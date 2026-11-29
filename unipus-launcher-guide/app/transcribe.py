import argparse
import json
from pathlib import Path
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parent.parent

def main():
    parser = argparse.ArgumentParser(description='离线英语听力转写')
    parser.add_argument('audio', type=Path, nargs='?')
    parser.add_argument('--batch', type=Path, nargs='+')
    parser.add_argument('--out', type=Path, help='输出文件前缀，不含扩展名')
    args = parser.parse_args()
    if args.batch:
        if args.audio or args.out or len(args.batch) % 2:
            parser.error('expected audio/output pairs')
        pairs = zip(args.batch[::2], args.batch[1::2])
    elif args.audio and args.out:
        pairs = [(args.audio, args.out)]
    else:
        parser.error('expected audio and --out')
    model = WhisperModel(str(ROOT / 'models/base.en'), device='cpu', compute_type='int8', local_files_only=True)
    for audio, prefix in pairs:
        transcribe(model, audio, prefix)

def transcribe(model, audio, prefix):
    if not audio.is_file():
        raise ValueError('音频文件不存在')
    targets = [Path(str(prefix) + ext) for ext in ['.json', '.md']]
    if any(p.exists() for p in targets):
        raise ValueError('输出文件已存在，请使用新的输出名称')
    segments, info = model.transcribe(str(audio), language='en', beam_size=5, vad_filter=True)
    rows = []
    for segment in segments:
        rows.append({'start': round(segment.start, 2), 'end': round(segment.end, 2), 'text': segment.text.strip(), 'avg_logprob': segment.avg_logprob})
    if not rows:
        raise RuntimeError('未识别到语音，未生成可用于解题的转写')
    prefix.parent.mkdir(parents=True, exist_ok=True)
    result = {'source': str(audio.resolve()), 'duration': info.duration, 'model': 'base.en', 'segments': rows}
    with targets[0].open('x', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    with targets[1].open('x', encoding='utf-8') as f:
        f.write('# 英语听力自动转写\n\n本地 base.en 自动识别，需核对。\n\n')
        f.write('\n\n'.join(f"[{r['start']:.2f}–{r['end']:.2f}s] {r['text']}" for r in rows))
    print(f'Transcribed {info.duration:.2f}s, {len(rows)} segments -> {targets[1]}')

if __name__ == '__main__':
    main()
