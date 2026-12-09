#!/usr/bin/env python3
"""Single entry point: offline mechanism checks or explicit real-provider experiment."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
mode = parser.add_mutually_exclusive_group()
mode.add_argument('--live', metavar='CONFIG', help='Run actual model calls using this model configuration')
mode.add_argument('--recover', metavar='CONFIG', help='Continue the recorded run-02 failure with one test counterexample')
mode.add_argument('--verify', metavar='CONFIG', help='Replay normal/fault submissions and let verification trigger live correction')
mode.add_argument('--ablate', metavar='CONFIG', help='Run three failure types, three feedback modes, and three repetitions')
parser.add_argument('--variant', choices=['short', 'long'], default='long')
parser.add_argument('--output')
args = parser.parse_args()
environment = os.environ.copy()
environment.update(PI_EXPERIMENT_LIVE='0', PI_EXPERIMENT_RECOVERY='0', PI_EXPERIMENT_VERIFY='0', PI_EXPERIMENT_ABLATION='0')
files = ['constraint-memory.test.ts', 'harness.test.ts', 'verification-gate.test.ts', 'verification-flow.test.ts', 'ablation-cases.test.ts', 'ablation-flow.test.ts']
default_output = 'evidence/ablation-run01' if args.ablate else ('evidence/verification-flow' if args.verify else ('evidence/recovery-run02-normal' if args.recover else 'evidence/live'))
output = Path(args.output or default_output).resolve()
if args.live or args.recover or args.verify or args.ablate:
    config_path = Path(args.live or args.recover or args.verify or args.ablate).resolve()
    config = json.loads(config_path.read_text())
    if not environment.get(config['apiKeyEnv']):
        sys.exit(f"Set the {config['apiKeyEnv']} environment variable before the live experiment.")
    environment.update(PI_EXPERIMENT_CONFIG=str(config_path), PI_EXPERIMENT_VARIANT=args.variant)
    if args.ablate:
        environment.update(PI_EXPERIMENT_ABLATION='1', PI_EXPERIMENT_ABLATION_OUTPUT=str(output))
        files = ['ablation-flow.test.ts']
    elif args.verify:
        environment.update(PI_EXPERIMENT_VERIFY='1', PI_EXPERIMENT_VERIFY_OUTPUT=str(output))
        files = ['verification-flow.test.ts']
    elif args.recover:
        environment.update(PI_EXPERIMENT_RECOVERY='1', PI_EXPERIMENT_RECOVERY_OUTPUT=str(output))
        files = ['recovery.test.ts']
    else:
        environment.update(PI_EXPERIMENT_LIVE='1', PI_EXPERIMENT_OUTPUT=str(output))
        files = ['live.test.ts']
outdir = output / 'runner' if (args.live or args.recover or args.verify or args.ablate) else root / 'evidence/offline'
outdir.mkdir(parents=True, exist_ok=True)
command = ['node', str(root.parent / 'pi/node_modules/vitest/dist/cli.js'), 'run', *files,
           '--config', 'vitest.config.ts', '--reporter=verbose', '--reporter=json',
           f'--outputFile.json={outdir / "vitest.json"}']
result = subprocess.run(command, cwd=root, env=environment, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
(outdir / 'run.log').write_text(result.stdout)
print(result.stdout)
sys.exit(result.returncode)
