import { flattenValidationErrors } from './validation.js';

describe('flattenValidationErrors', () => {
  it('flattens nested errors into dotted paths', () => {
    const result = flattenValidationErrors([
      {
        property: 'email',
        constraints: { isEmail: 'email must be an email' },
        children: [],
      },
      {
        property: 'recipient',
        children: [
          {
            property: 'accountNumber',
            constraints: { length: 'accountNumber must be 10 digits' },
            children: [],
          },
        ],
      },
    ]);
    expect(result).toEqual({
      email: ['email must be an email'],
      'recipient.accountNumber': ['accountNumber must be 10 digits'],
    });
  });
});
