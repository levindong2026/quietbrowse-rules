import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

BINARY = Path(os.environ.get('RULE_COMPILER_BINARY', 'Tools/RuleCompiler/.build/debug/RuleCompiler')).resolve()

class CompilerCLITests(unittest.TestCase):
    def test_unknown_arguments_are_rejected(self):
        result = subprocess.run([BINARY, '--invented-option'], capture_output=True)
        self.assertNotEqual(result.returncode, 0)

    def test_catalog_produces_four_lists_and_auditable_manifest(self):
        with tempfile.TemporaryDirectory(prefix='QuietBrowseCompiler-') as folder:
            root = Path(folder)
            source = b'||ads.example^\n||stats.example^\n||media.example^\n||banners.example^\n||bad.example^$made-up-option\n'
            (root / 'rules.txt').write_bytes(source)
            catalog = {
                'schemaVersion': 1, 'version': 'test-en-1', 'publishedAt': '2026-10-15T00:00:00Z',
                'locale': 'en', 'resourceBaseURL': 'https://rules.example.test/test-en-1/',
                'sources': [{'name': 'Fixture', 'url': 'https://example.test/rules.txt', 'path': 'rules.txt',
                    'version': '1', 'revision': 'test', 'sha256': hashlib.sha256(source).hexdigest(),
                    'license': 'CC-BY-SA-3.0', 'licenseURL': 'https://example.test/license', 'language': 'en'}]
            }
            (root / 'catalog.json').write_text(json.dumps(catalog))
            output = root / 'output'
            result = subprocess.run([BINARY, '--sources', root / 'catalog.json', '--output', output,
                                     '--safari-version', '17'], capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertTrue((output / 'manifest-payload.json').exists(), 'Compiler must actually produce rule artifacts')
            manifest = json.loads((output / 'manifest-payload.json').read_text())
            self.assertEqual([s['index'] for s in manifest['shards']], [1, 2, 3, 4])
            for part in manifest['shards']:
                raw = (output / f"rules-{part['index']}.json").read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), part['sha256'])
                self.assertEqual(len(json.loads(raw)), part['ruleCount'])
            report = json.loads((output / 'coverage.json').read_text())
            self.assertEqual([r['line'] for r in report['unsupported']], [5])
            self.assertEqual(report['unsupported'][0]['source'], 'Fixture')
            key = root / 'private-signing-key'
            key.write_bytes(os.urandom(32))
            key.chmod(0o600)
            signed = subprocess.run([BINARY, '--sources', root / 'catalog.json', '--output', output,
                                    '--safari-version', '17', '--signing-key-file', key], capture_output=True)
            self.assertEqual(signed.returncode, 0, signed.stderr.decode())
            envelope = json.loads((output / 'manifest-envelope.json').read_text())
            import base64
            self.assertEqual(json.loads(base64.b64decode(envelope['payload'])), manifest)
            self.assertEqual(len(base64.b64decode(envelope['signature'])), 64)
            self.assertEqual(len(base64.b64decode((output / 'public-key.txt').read_text())), 32)
            repeated = subprocess.run([BINARY, '--sources', root / 'catalog.json', '--output', output,
                                      '--safari-version', '17'], capture_output=True)
            self.assertEqual(repeated.returncode, 0, repeated.stderr.decode())
            original_manifest = (output / 'manifest-payload.json').read_bytes()
            (root / 'rules.txt').write_bytes(source + b'||unexpected.example^\n')
            damaged = subprocess.run([BINARY, '--sources', root / 'catalog.json', '--output', output,
                                     '--safari-version', '17'], capture_output=True)
            self.assertNotEqual(damaged.returncode, 0)
            self.assertEqual((output / 'manifest-payload.json').read_bytes(), original_manifest)
            (root / 'rules.txt').write_bytes(source)
            catalog['version'] = 'version-with-newline\n'
            (root / 'catalog.json').write_text(json.dumps(catalog))
            invalid_version = subprocess.run([BINARY, '--sources', root / 'catalog.json', '--output', output,
                                             '--safari-version', '17'], capture_output=True)
            self.assertNotEqual(invalid_version.returncode, 0)
            self.assertEqual((output / 'manifest-payload.json').read_bytes(), original_manifest)

if __name__ == '__main__':
    unittest.main()
