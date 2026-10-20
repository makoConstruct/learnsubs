"""Local reference workflow. No model, audio or network service is invoked."""
import argparse
import subprocess
import sys
from pathlib import Path

from .corpus import import_sample, load_sample, set_eligibility
from .evaluate import evaluate
from .requests import import_answer, prepare_request
from .review import compare_annotations, freeze_reference, record_review
from .schema import load_json, require, write_artifact


def private_root(root):
    root = Path(root).resolve()
    existing = root
    while not existing.exists():
        existing = existing.parent
    result = subprocess.run(["git", "-C", str(existing), "rev-parse", "--show-toplevel"], text=True, capture_output=True)
    if result.returncode == 0:
        repo = Path(result.stdout.strip()).resolve()
        relative = root.relative_to(repo)
        ignored = subprocess.run(["git", "-C", str(repo), "check-ignore", "-q", "--", str(relative) + "/"], capture_output=True)
        require(ignored.returncode == 0, "root", "private corpus inside a repository must be gitignored; use work/quality or an external directory")
        tracked = subprocess.run(["git", "-C", str(repo), "ls-files", "--", str(relative)], capture_output=True)
        require(not tracked.stdout, "root", "destination contains tracked files; choose a gitignored directory")
    return root


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, default=Path("work/quality"))
    sub = p.add_subparsers(dest="command", required=True)
    def command(name, *flags):
        child = sub.add_parser(name)
        for flag in flags:
            child.add_argument("--" + flag, required=True)
        return child
    command("import", "config")
    command("eligibility", "sample", "verdict", "reviewer", "note")
    q = command("request", "sample", "translation", "pass-id", "model")
    q.add_argument("--settings", type=Path)
    command("answer", "request", "response", "author")
    command("compare", "sample", "left", "right")
    q = command("review", "sample", "decision")
    q.add_argument("--candidates", nargs="+", required=True)
    q = command("freeze", "label")
    q.add_argument("--reviews", nargs="+", required=True)
    command("evaluate", "reference", "predictions")
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        root = private_root(args.root)
        if args.command == "import":
            config_path = Path(args.config).resolve()
            config = load_json(config_path)
            config["media_path"] = str(config_path.parent / config["media_path"])
            for track in config["tracks"].values():
                track["path"] = str(config_path.parent / track["path"])
            result = import_sample(root, config)
        elif args.command == "eligibility":
            result = set_eligibility(root, args.sample, verdict=args.verdict, reviewer=args.reviewer, note=args.note)
        elif args.command == "request":
            request = prepare_request(load_sample(root, args.sample), translation=args.translation,
                                      pass_id=args.pass_id, model=args.model,
                                      settings=load_json(args.settings) if args.settings else {})
            result = write_artifact(root, "requests", request)
        elif args.command == "answer":
            try:
                response = load_json(Path(args.response))
            except (ValueError, UnicodeError) as exc:
                response = {"invalid_json": Path(args.response).read_text(errors="replace"), "parse_error": str(exc)}
            result = import_answer(root, load_json(Path(args.request)), response, author=load_json(Path(args.author)))
        elif args.command == "compare":
            result = write_artifact(root, "comparisons", compare_annotations(load_json(Path(args.left)), load_json(Path(args.right)), load_sample(root, args.sample)))
        elif args.command == "review":
            result = record_review(root, load_sample(root, args.sample), [load_json(Path(p)) for p in args.candidates], load_json(Path(args.decision)))
        elif args.command == "freeze":
            result = freeze_reference(root, [load_json(Path(p)) for p in args.reviews], label=args.label)
        elif args.command == "evaluate":
            reference = load_json(Path(args.reference))
            manifest_path = Path(args.predictions).resolve()
            manifest = load_json(manifest_path)
            predictions = {}
            for key, path in manifest.items():
                if path is None:
                    predictions[key] = None
                else:
                    try:
                        predictions[key] = load_json(manifest_path.parent / path)
                    except (OSError, ValueError, TypeError) as exc:
                        predictions[key] = {"invalid_prediction": str(exc)}
            result = write_artifact(root, "reports", evaluate(reference, predictions, {e["sample"]["revision"]: e["sample"] for e in reference["entries"]}))
        print(result)
        return 0
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print(f"Quality workflow: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
