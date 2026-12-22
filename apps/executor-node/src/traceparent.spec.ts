import { isValidTraceparent } from './traceparent';

const VALID = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('isValidTraceparent (RT-02)', () => {
  it('accepts a canonical W3C traceparent', () => {
    expect(isValidTraceparent(VALID)).toBe(true);
    expect(isValidTraceparent('01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00')).toBe(true);
  });

  it.each([
    ['newline injection', `${VALID}\nX-Injected: 1`],
    ['trailing newline', `${VALID}\n`],
    ['overlong', `${VALID}00`],
    ['short', '00-abc-def-01'],
    ['all-zero trace-id', '00-00000000000000000000000000000000-00f067aa0ba902b7-01'],
    ['all-zero parent-id', '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01'],
    ['version ff', 'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'],
    ['uppercase', '00-4BF92F3577B34DA6A3CE929D0E0E4736-00F067AA0BA902B7-01'],
    ['non-hex', '00-4bf92f3577b34da6a3ce929d0e0e47zz-00f067aa0ba902b7-01'],
    ['malformed', 'not-a-traceparent'],
    ['empty', ''],
    ['surrounding spaces', ` ${VALID} `],
    ['non-string', 123],
    ['null', null],
    ['undefined', undefined],
    ['object', { traceparent: VALID }],
  ])('rejects %s without throwing', (_label, value) => {
    expect(() => isValidTraceparent(value)).not.toThrow();
    expect(isValidTraceparent(value)).toBe(false);
  });
});
