#!/usr/bin/env python3
"""Prepare the exact Pi release used by this experiment."""
from pathlib import Path
import hashlib
import subprocess
from restore_model_data import restore

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent / 'pi'
COMMIT = 'faac585884ae2c013a6b1400f3e9e77f10b34bac'
ARCHIVE_SHA = 'd68312ec574bc959cb7fee26da4f4876d067aed9bbbe76e876359e60d2294747'

if not REPO.exists():
    subprocess.run(['git', 'clone', '--depth', '1', '--branch', 'v1.6.0',
                    'https://github.com/earendil-works/pi.git', str(REPO)], check=True)
head = subprocess.check_output(['git', '-C', str(REPO), 'rev-parse', 'HEAD'], text=True).strip()
if head != COMMIT:
    raise SystemExit(f'Expected {COMMIT}, found {head}; existing checkout was left unchanged.')
archive = ROOT / 'vendor/earendil-works-pi-ai-1.6.0.tgz'
if hashlib.sha256(archive.read_bytes()).hexdigest() != ARCHIVE_SHA:
    raise SystemExit('Release archive hash does not match.')
subprocess.run(['npm', 'ci', '--ignore-scripts'], cwd=REPO, check=True)
print(f'Restored {restore(REPO, archive)} catalog files.')
subprocess.run(['npm', 'run', 'check:model-data', '--workspace', 'packages/ai'], cwd=REPO, check=True)
