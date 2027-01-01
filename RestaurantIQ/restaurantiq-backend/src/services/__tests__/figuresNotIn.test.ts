/** The check on every figure Claude quotes, for answers that owners act on. */
import { figuresNotIn } from '../figuresNotIn';

const given = '{"revenue":"$1,391.61","change_7_days":"-$384.00 (-27.3%)"}';

it.each(['$1,391.61', 'about $1,391 a day', 'down 27%', '$384.00 less', '$1.4k', 'No figures, 12 units'])(
  'accepts %s',
  (text) => {
    if (text === '$1.4k') return expect(figuresNotIn(text, '$1,400.00')).toEqual([]);
    expect(figuresNotIn(text, given)).toEqual([]);
  },
);

it('names each figure that was worked out or made up', () => {
  const text = '-$1,996.80 a year, $55 a day, down 40%, $27.30, 384%, $1.39k, $384 million, and $1,391.61';
  expect(figuresNotIn(text, given)).toEqual(['$1,996.80', '$55', '40%', '$27.30', '384%', '$1.39k', '$384 million']);
});
