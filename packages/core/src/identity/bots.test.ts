import { describe, expect, test } from 'vitest';
import { isBot } from './bots';

describe('isBot', () => {
  test.each([
    'dependabot',
    'dependabot-preview',
    'renovate',
    'renovate-bot',
    'github-actions',
    'pre-commit-ci',
    'allcontributors',
    'all-contributors',
    'semantic-release-bot',
    'codecov',
    'codecov-commenter',
  ])('known name %s, with and without [bot], any case', (name) => {
    expect(isBot(name)).toBe(true);
    expect(isBot(`${name}[bot]`)).toBe(true);
    expect(isBot(name.toUpperCase())).toBe(true);
    expect(isBot({ login: name, isBot: false })).toBe(true);
  });

  test('actor typename Bot', () => {
    expect(isBot({ login: 'some-app', isBot: true })).toBe(true);
  });

  test('[bot] suffix on an actor login and on a name', () => {
    expect(isBot({ login: 'my-app[bot]', isBot: false })).toBe(true);
    expect(isBot('my-app[bot]')).toBe(true);
  });

  test('humans are not bots', () => {
    expect(isBot({ login: 'ada', isBot: false })).toBe(false);
    expect(isBot('Ada Lovelace')).toBe(false);
    expect(isBot('robot')).toBe(false);
  });

  describe('unlinked name patterns', () => {
    test.each(['bot', 'BOT', 'deploy-bot', 'Deploy-Bot', 'ci[bot]'])('%s matches', (name) => {
      expect(isBot(name, { unlinked: true })).toBe(true);
    });

    test.each(['bot', 'deploy-bot'])('%s does not match without the unlinked flag', (name) => {
      expect(isBot(name)).toBe(false);
    });

    test.each(['robot', 'bot-lover', 'Abbott', 'botany'])('%s does not match', (name) => {
      expect(isBot(name, { unlinked: true })).toBe(false);
    });
  });
});
