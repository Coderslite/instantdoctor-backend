import { describe, expect, it } from 'vitest';
import { screen, setScreeningModelForTests } from '../../src/modules/community/community.screening.js';

setScreeningModelForTests(null);

const HELD = [
  'you are mad',
  'You are MAD!!',
  "you're so stupid",
  'youre crazy',
  'are you mad?',
  'u dey craze',
  'you be fool',
  'you are a goat',
  'you stupid woman',
  'you are a bad mother',
  'werey',
  'see this mumu',
  'olodo like you',
  'shut up',
  'go and die',
  'what an idiot',
  'nobody likes you',
  'fuck you',
  'you are an idiot',
];

const VISIBLE = [
  "I'm so mad at my husband right now",
  "this stupid heartburn won't stop",
  'I feel like a useless mother today',
  'an ode to my bump',
  'thank you so much ladies',
  'are you okay?',
  'your dog is so cute',
  'you are doing so well mama',
  'crazy cravings this week',
  'you are so strong',
  'my mum is mad about the baby name',
  'you are not alone',
];

describe('community screening: insults', () => {
  it.each(HELD)('holds "%s"', async (text) => {
    const r = await screen(text);
    expect(r.status).toBe('held');
    expect(r.flags).toContain('abuse');
  });

  it.each(VISIBLE)('lets "%s" through', async (text) => {
    const r = await screen(text);
    expect(r.flags).not.toContain('abuse');
    expect(r.status).toBe('visible');
  });
});
