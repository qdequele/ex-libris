import { describe, expect, it, vi } from 'vitest';

vi.mock('./search', () => ({ withSearchClient: vi.fn() }));
vi.mock('./functions', () => ({ FunctionCallError: class FunctionCallError extends Error {} }));

const { catalogueSearchParams } = await import('./catalogue');

describe('catalogueSearchParams', () => {
  it('searches text as text', () => {
    expect(catalogueSearchParams('harry potter')).toEqual({ q: 'harry potter' });
    expect(catalogueSearchParams('1984')).toEqual({ q: '1984' });
  });

  it('turns an ISBN into an exact filter on the ISBN-13', () => {
    expect(catalogueSearchParams('978-2-07-036822-8')).toEqual({
      q: '',
      filter: 'isbns = "9782070368228"',
    });
    expect(catalogueSearchParams('2-07-036822-x')).toEqual({
      q: '',
      filter: 'isbns = "9782070368228"',
    });
  });

  it('leaves an invalid ISBN to the text search', () => {
    expect(catalogueSearchParams('9782070368229')).toEqual({ q: '9782070368229' });
  });
});
