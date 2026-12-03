"""Read one UTF-8 JSON batch from stdin. Process exit releases the CUDA context."""
import json
import os
from pathlib import Path
import sys

def synthesize(job):
    import torch
    from omnivoice import OmniVoice
    from sound import save_voice_line

    if not torch.cuda.is_available():
        raise RuntimeError("OmniVoice requires CUDA in the isolated omnivoicePython runtime")
    torch.cuda.reset_peak_memory_stats()
    model = OmniVoice.from_pretrained(job['model'], device_map='cuda:0', dtype=torch.float16, asr_device='cpu')
    model.eval()
    param = next(model.parameters())
    if param.device != torch.device('cuda:0') or param.dtype != torch.float16:
        raise RuntimeError(f"Unexpected OmniVoice placement: {param.device}, {param.dtype}")
    print(f"OmniVoice {job['model']} on {param.device}, {param.dtype}", flush=True)
    prompts = {}
    for line in job['lines']:
        options = {}
        if job.get('refAudio'):
            transcript = line.get('refText') or None
            if transcript not in prompts:
                prompts[transcript] = model.create_voice_clone_prompt(ref_audio=job['refAudio'], ref_text=transcript)
            options['voice_clone_prompt'] = prompts[transcript]
        elif line.get('instruct'):
            # OmniVoice accepts attribute tags; implement the studio's energetic delivery with its speed control.
            tags = [tag.strip() for tag in line['instruct'].replace('，', ',').split(',') if tag.strip()]
            if any(tag.casefold() == 'energetic' for tag in tags):
                options['speed'] = 1.08
                tags = [tag for tag in tags if tag.casefold() != 'energetic']
            if tags:
                options['instruct'] = ', '.join(tags)
        audio = model.generate(text=line['text'], language='Vietnamese', **options)
        save_voice_line(line, audio[0], model.sampling_rate, Path(job['directory']))
    torch.cuda.synchronize()
    print(f"Peak CUDA memory: allocated {torch.cuda.max_memory_allocated()/2**20:.1f} MiB, "
          f"reserved {torch.cuda.max_memory_reserved()/2**20:.1f} MiB", flush=True)


def main():
    job = json.load(sys.stdin)
    config = json.loads((Path(__file__).resolve().parents[1] / 'studio.config.json').read_text(encoding='utf-8'))
    cache = Path(config['hfCache'])
    scratch = Path(job['directory']).resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    os.environ.update(HF_HOME=str(cache), HF_HUB_CACHE=str(cache / 'hub'), HF_XET_CACHE=str(cache / 'xet'),
                      TORCH_HOME=str(cache / 'torch'), NUMBA_CACHE_DIR=str(cache / 'numba'),
                      TEMP=str(scratch), TMP=str(scratch), TMPDIR=str(scratch),
                      PATH=str(Path(config['ffmpeg']).parent) + os.pathsep + os.environ['PATH'])
    import torch
    with torch.inference_mode():
        synthesize(job)


if __name__ == '__main__':
    main()
