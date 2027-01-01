import { defineConfig } from '@williamthorsen/release-kit/config';

export default defineConfig({
  repoLabels: {
    extends: ['common'],
    labels: {
      'ci-failure': {
        color: 'd93f0b',
        description: 'CI failed on the default branch; investigate and fix the cause',
      },
      'scope:root': { color: '00ff96' },
      'scope:workflows': { color: '00ff96' },
      'skip-changelog': {
        color: 'cccccc',
        description: 'Changes a reusable workflow in a way that callers cannot observe, so needs no changelog entry',
      },
    },
  },
});
