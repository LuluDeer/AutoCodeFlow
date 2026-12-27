import {
  MIN_SECRET_REDACT_LENGTH,
  REDACTED_PLACEHOLDER,
  SecretStreamRedactor,
  clearExecutionSecrets,
  collectExecutionSecretNeedles,
  collectSecretNeedles,
  getExecutionSecretNeedles,
  registerExecutionSecrets,
  scrubExecutionMessage,
  scrubExecutionText,
} from './secret-stream-redactor';

describe('secret-stream-redactor', () => {
  afterEach(() => {
    clearExecutionSecrets('exec-1');
    clearExecutionSecrets('exec-2');
  });

  describe('collectSecretNeedles', () => {
    it('collects secrets with length >= 6 and skips shorter or whitespace-only values', () => {
      const needles = collectSecretNeedles(
        {
          SHORT: '12345',
          EXACT_SIX: 'sec123',
          SPACES: '        ',
          EMPTY: '',
          NULLISH: null,
          UNDEF: undefined,
          LONG_TOKEN: 'sk-live-abcdef123456',
          NUM_SECRET: 12345678,
        },
        ['tok_callback_987654321'],
      );

      expect(MIN_SECRET_REDACT_LENGTH).toBe(6);
      expect(needles).toContain('sec123');
      expect(needles).toContain('sk-live-abcdef123456');
      expect(needles).toContain('12345678');
      expect(needles).toContain('tok_callback_987654321');
      expect(needles).not.toContain('12345');
      expect(needles).not.toContain('        ');
      // Sorted longest-first so regex alternation prefers the longest match.
      for (let i = 1; i < needles.length; i++) {
        expect(needles[i - 1].length).toBeGreaterThanOrEqual(needles[i].length);
      }
    });

    it('includes URL-encoded forms (encodeURIComponent, RFC 3986, + spaces, lowercase hex)', () => {
      const secret = 'p@ss/w+rd 123!';
      const needles = collectSecretNeedles({ API_PASS: secret });

      expect(needles).toContain(secret);
      expect(needles).toContain(encodeURIComponent(secret));
      expect(needles).toContain(encodeURIComponent(secret).replace(/%20/g, '+'));
      expect(needles).toContain('p%40ss%2Fw%2Brd%20123%21');
      expect(needles).toContain('p%40ss%2fw%2brd%20123%21');
    });
  });

  describe('SecretStreamRedactor', () => {
    it('acts as a zero-buffer pass-through when no secrets are configured', () => {
      const redactor = new SecretStreamRedactor([]);
      expect(redactor.hasSecrets).toBe(false);
      expect(redactor.overlapLength).toBe(0);
      expect(redactor.write('hello')).toBe('hello');
      expect(redactor.write(' world')).toBe(' world');
      expect(redactor.flush()).toBe('');
      expect(redactor.scrub('plain text')).toBe('plain text');
    });

    it('scrubs secrets split across arbitrary 2-chunk and 1-byte chunk boundaries', () => {
      const secret = 'ghp_SuperSecretToken987654';
      const needles = collectSecretNeedles({ GH_TOKEN: secret });

      // Split right in the middle of the secret
      const twoChunk = new SecretStreamRedactor(needles);
      expect(twoChunk.overlapLength).toBe(secret.length - 1);
      const outA = twoChunk.write(`auth=${secret.slice(0, 10)}`);
      const outB = twoChunk.write(`${secret.slice(10)} done`);
      const outC = twoChunk.flush();
      const combined = outA + outB + outC;
      expect(combined).toBe(`auth=${REDACTED_PLACEHOLDER} done`);
      expect(combined).not.toContain(secret);

      // Split 1 character at a time
      const byteByByte = new SecretStreamRedactor(needles);
      const input = `prefix:${secret}:suffix:${secret}`;
      let streamed = '';
      for (const ch of input) {
        streamed += byteByByte.write(ch);
      }
      streamed += byteByByte.flush();
      expect(streamed).toBe(
        `prefix:${REDACTED_PLACEHOLDER}:suffix:${REDACTED_PLACEHOLDER}`,
      );
    });

    it('handles overlapping prefix secrets without leaking suffix across chunks', () => {
      const needles = collectSecretNeedles({
        SHORT: 'secret_abc',
        LONG: 'secret_abcdef',
      });
      const redactor = new SecretStreamRedactor(needles);

      const p1 = redactor.write('hello secret_abc');
      const p2 = redactor.write('def world');
      const p3 = redactor.flush();

      expect(p1 + p2 + p3).toBe(`hello ${REDACTED_PLACEHOLDER} world`);
    });

    it('scrubs URL-encoded secrets and regex metacharacters cleanly', () => {
      const raw = 'p$ss+w*rd(1)[2]?.^\\$';
      const needles = collectSecretNeedles({ PASS: raw });
      const redactor = new SecretStreamRedactor(needles);

      const input = `raw=${raw} url=${encodeURIComponent(raw)}`;
      const splitAt = Math.floor(input.length / 2);
      const result =
        redactor.write(input.slice(0, splitAt)) +
        redactor.write(input.slice(splitAt)) +
        redactor.flush();

      expect(result).toBe(
        `raw=${REDACTED_PLACEHOLDER} url=${REDACTED_PLACEHOLDER}`,
      );
      expect(result).not.toContain(raw);
      expect(result).not.toContain(encodeURIComponent(raw));
    });

    it('flushes non-secret trailing carry buffer intact on stream end', () => {
      const redactor = new SecretStreamRedactor(['very_long_secret_value_123456']);
      const chunk = redactor.write('short line\n');
      expect(chunk).toBe(''); // held in carry buffer until flush
      expect(redactor.flush()).toBe('short line\n');
      expect(redactor.flush()).toBe(''); // idempotent after flush
    });
  });

  describe('execution secret registry', () => {
    it('registers, merges, collects AUTOFLOW_CALLBACK_TOKEN, scrubs text, and clears cleanly', () => {
      registerExecutionSecrets('exec-1', { API_KEY: 'key/with+special=chars' });
      registerExecutionSecrets('exec-1', undefined, 'cb_token_abcdef123456');

      const needles = collectExecutionSecretNeedles('exec-1', {
        AUTOFLOW_CALLBACK_TOKEN: 'env_cb_token_999888777',
      });
      expect(needles).toContain('key/with+special=chars');
      expect(needles).toContain(encodeURIComponent('key/with+special=chars'));
      expect(needles).toContain('cb_token_abcdef123456');
      expect(needles).toContain('env_cb_token_999888777');

      const scrubbed = scrubExecutionMessage(
        'exec-1',
        'request failed for https://u:key%2Fwith%2Bspecial%3Dchars@api token=cb_token_abcdef123456',
      );
      expect(scrubbed).toBe(
        `request failed for https://u:${REDACTED_PLACEHOLDER}@api token=${REDACTED_PLACEHOLDER}`,
      );
      expect(scrubExecutionText('exec-1', undefined)).toBeUndefined();

      clearExecutionSecrets('exec-1');
      expect(getExecutionSecretNeedles('exec-1')).toEqual([]);
      expect(scrubExecutionMessage('exec-1', 'cb_token_abcdef123456')).toBe(
        'cb_token_abcdef123456',
      );
    });
  });
});
