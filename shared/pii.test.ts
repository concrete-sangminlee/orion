import { describe, expect, it } from 'vitest'
import {
  PiiStreamRestorer,
  PiiVault,
  classifyThirteenDigits,
  findPii,
  hasRegistrationCheckDigit,
  isBusinessRegistrationNumber,
  isCorporateRegistrationNumber,
  headAtBoundary,
  luhnValid,
  maskAroundCaret,
  maskPii,
  maskTexts,
  restorePii,
  tailAtBoundary,
} from './pii'

const kinds = (text: string, terms: string[] = []) => findPii(text, terms).map((m) => `${m.kind}:${m.value}`)

describe('check digits', () => {
  it('validates 사업자등록번호 with the 국세청 algorithm', () => {
    expect(isBusinessRegistrationNumber('1234567891')).toBe(true)
    expect(isBusinessRegistrationNumber('1234567890')).toBe(false)
    // The 9th digit's ×5 carry is part of the sum.
    expect(isBusinessRegistrationNumber('2208162517')).toBe(true)
  })

  it('validates 법인등록번호', () => {
    expect(isCorporateRegistrationNumber('1101112345670')).toBe(true)
    expect(isCorporateRegistrationNumber('1101112345671')).toBe(false)
  })

  it('validates the pre-2020 registration check digit, foreigners included', () => {
    // 9·2+0·3+0·4+1·5+0·6+1·7+1·8+2·9+3·2+4·3+5·4+6·5 = 124; (11 - 124 % 11) % 10 = 8
    expect(hasRegistrationCheckDigit('9001011234568')).toBe(true)
    expect(hasRegistrationCheckDigit('9001011234561')).toBe(false)
    // Foreigner (7th digit 5): sum 156; (13 - 156 % 11) % 10 = 1
    expect(hasRegistrationCheckDigit('9001015234561')).toBe(true)
  })

  it('applies Luhn to card numbers', () => {
    expect(luhnValid('4111111111111111')).toBe(true)
    expect(luhnValid('4111111111111112')).toBe(false)
  })
})

describe('classifyThirteenDigits', () => {
  it('reads a real birth date and century digit as a registration number, with or without a check digit', () => {
    expect(classifyThirteenDigits('9001011234568')).toBe('rrn')
    expect(classifyThirteenDigits('9001011234561')).toBe('rrn')
    // Issued after October 2020: random tail, no check digit.
    expect(classifyThirteenDigits('2103154987022')).toBe('rrn')
    expect(classifyThirteenDigits('9001015234563')).toBe('foreignerRn')
  })

  it('reads a valid corporate check digit as 법인등록번호 when the registration check digit fails', () => {
    expect(classifyThirteenDigits('1101112345670')).toBe('corporateRn')
  })

  it('rejects impossible dates without a corporate check digit', () => {
    expect(classifyThirteenDigits('9013451234569')).toBeNull()
    expect(classifyThirteenDigits('0102301234560')).toBeNull() // 30 February
  })
})

describe('findPii', () => {
  it('finds every kind in a realistic client memo', () => {
    const memo = [
      '고객 홍길동 (900101-1234561), 외국인 900101-5234563',
      '사업자 123-45-67891 / 1234567891, 법인 110111-2345670',
      '카드 4111-1111-1111-1111, 휴대폰 010-1234-5678, +82 10 9876 5432, 사무실 (02) 123-4567, 031-123-4567',
      '이메일 hong.gildong@example.co.kr',
      '국민은행 계좌번호: 123456-01-123456, 여권번호 M12345678',
    ].join('\n')
    expect(kinds(memo, ['홍길동'])).toEqual([
      'custom:홍길동',
      'rrn:900101-1234561',
      'foreignerRn:900101-5234563',
      'businessRn:123-45-67891',
      'businessRn:1234567891',
      'corporateRn:110111-2345670',
      'card:4111-1111-1111-1111',
      'phone:010-1234-5678',
      'phone:+82 10 9876 5432',
      'phone:02) 123-4567',
      'phone:031-123-4567',
      'email:hong.gildong@example.co.kr',
      'account:123456-01-123456',
      'passport:M12345678',
    ])
  })

  it('finds Amex (4-6-5) and Diners (4-6-4) card numbers, Luhn-checked', () => {
    expect(kinds('Amex 3782 822463 10005, Diners 3056-930902-5904')).toEqual(['card:3782 822463 10005', 'card:3056-930902-5904'])
    expect(kinds('3782 822463 10006')).toEqual([])
  })

  it('leaves ordinary numbers alone', () => {
    const text = '2024-01-15 신고, 금액 12,345,678원, 버전 1.2.3, 주문 1234567890, 세율 0.022%, 2024. 5. 31.'
    expect(findPii(text)).toEqual([])
  })

  it('needs a banking word before an account number and a passport word before a passport number', () => {
    expect(findPii('주문번호 123456-01-123456')).toEqual([])
    expect(kinds('신한 110-123-456789 으로 입금')).toEqual(['account:110-123-456789'])
    expect(findPii('모델 M12345678')).toEqual([])
  })

  it('does not match inside longer digit runs or identifiers', () => {
    expect(findPii('x9001011234561')).toEqual([])
    expect(findPii('90010112345619')).toEqual([])
    expect(findPii('id_010-1234-5678x')).toEqual([])
  })

  it('matches custom terms longest first and ignores terms shorter than two characters', () => {
    expect(kinds('주식회사 오리온세무 대표 김', ['오리온', '주식회사 오리온세무', '김'])).toEqual(['custom:주식회사 오리온세무'])
  })
})

describe('maskPii / restorePii', () => {
  it('gives the same value the same placeholder and restores the reply', () => {
    const vault = new PiiVault()
    const { text, counts } = maskPii('A 900101-1234561, B 900101-1234561, C 010-1111-2222', vault)
    expect(text).toBe('A [주민등록번호-1], B [주민등록번호-1], C [전화번호-1]')
    expect(counts).toEqual({ rrn: 2, phone: 1 })
    expect(restorePii('[주민등록번호-1]님의 연락처는 [전화번호-1]입니다. [전화번호-9]', vault))
      .toBe('900101-1234561님의 연락처는 010-1111-2222입니다. [전화번호-9]')
  })

  it('keeps numbering across texts that share a vault', () => {
    const vault = new PiiVault()
    expect(maskPii('a@b.io', vault).text).toBe('[이메일-1]')
    expect(maskPii('c@d.io a@b.io', vault).text).toBe('[이메일-2] [이메일-1]')
  })

  it('keeps values that share their digits apart', () => {
    const vault = new PiiVault()
    const { text } = maskPii('kim2024@naver.com, lee2024@daum.net, 여권 M12345678, 여권 S12345678', vault)
    expect(text).toBe('[이메일-1], [이메일-2], 여권 [여권번호-1], 여권 [여권번호-2]')
    expect(restorePii('[이메일-1] [이메일-2] [여권번호-1] [여권번호-2]', vault))
      .toBe('kim2024@naver.com lee2024@daum.net M12345678 S12345678')
  })

  it('restores each spelling of a number as it was written', () => {
    const spellings = [
      ['010-1234-5678', '01012345678'],
      ['900101-1234568', '9001011234568'],
      ['4111 1111 1111 1111', '4111-1111-1111-1111'],
      ['(02)123-4567', '02-123-4567'],
      ['Kim@Example.com', 'kim@example.com'],
    ]
    for (const [a, b] of spellings) {
      const vault = new PiiVault()
      const { text } = maskPii(`${a} / ${b}`, vault)
      expect(text).not.toContain(a)
      expect(text).not.toContain(b)
      expect(restorePii(text, vault)).toBe(`${a} / ${b}`)
    }
  })

  it('never issues or restores a placeholder that was already in the input', () => {
    const vault = new PiiVault()
    const { texts } = maskTexts(['a@b.io 메모', '템플릿: [이메일-1], [전화번호-2]'], vault)
    expect(texts).toEqual(['[이메일-2] 메모', '템플릿: [이메일-1], [전화번호-2]'])
    expect(restorePii('[이메일-1] [이메일-2] [전화번호-2]', vault)).toBe('[이메일-1] a@b.io [전화번호-2]')
    // Within one text too.
    const single = new PiiVault()
    expect(maskPii('[이메일-1] c@d.io', single).text).toBe('[이메일-1] [이메일-2]')
    expect(restorePii('[이메일-1]', single)).toBe('[이메일-1]')
  })

  it('masks only the selected kinds', () => {
    const vault = new PiiVault()
    expect(maskPii('a@b.io 010-1111-2222', vault, { kinds: new Set(['phone']) }).text).toBe('a@b.io [전화번호-1]')
  })
})

describe('maskAroundCaret', () => {
  it('masks an identifier the caret splits and puts the caret after its placeholder', () => {
    const vault = new PiiVault()
    const out = maskAroundCaret('rrn = "900101-12', '34568"\nphone = 010-1111-2222', vault)
    expect(out).toEqual({ prefix: 'rrn = "[주민등록번호-1]', suffix: '"\nphone = [전화번호-1]', counts: { rrn: 1, phone: 1 } })
    expect(restorePii('[주민등록번호-1]', vault)).toBe('900101-1234568')
  })

  it('splits unmasked text at the caret', () => {
    const out = maskAroundCaret('a@b.io x', 'yz', new PiiVault())
    expect(out).toEqual({ prefix: '[이메일-1] x', suffix: 'yz', counts: { email: 1 } })
  })
})

describe('window trimming', () => {
  it('starts a tail window at a line break so no tail of an identifier is kept', () => {
    const text = 'id 900101-1234568\nnext line'
    // A plain slice(-12) would start inside the number.
    expect(tailAtBoundary(text, 12)).toBe('\nnext line')
    expect(tailAtBoundary(text, 100)).toBe(text)
    expect(tailAtBoundary('a 900101-1234568 b', 9)).toBe(' b')
    expect(tailAtBoundary('9001011234568', 6)).toBe('')
  })

  it('ends a head window at a line break', () => {
    const text = 'first line\n010-1111-2222 x'
    expect(headAtBoundary(text, 16)).toBe('first line\n')
    expect(headAtBoundary('a 900101-1234568 b', 9)).toBe('a ')
    expect(headAtBoundary(text, 100)).toBe(text)
  })
})

describe('PiiStreamRestorer', () => {
  it('restores placeholders split across chunks', () => {
    const vault = new PiiVault()
    maskPii('900101-1234561', vault)
    const restorer = new PiiStreamRestorer(vault)
    const out = ['번호는 [주민', '등록번호', '-1]입니다 [', 'x] 끝'].map((chunk) => restorer.push(chunk)).join('') + restorer.flush()
    expect(out).toBe('번호는 900101-1234561입니다 [x] 끝')
  })

  it('flushes an unclosed bracket at the end', () => {
    const restorer = new PiiStreamRestorer(new PiiVault())
    expect(restorer.push('arr[i')).toBe('arr')
    expect(restorer.flush()).toBe('[i')
  })
})

describe('performance', () => {
  // The masker runs in the main process on every cloud request, over whole
  // files and chat histories: no input may make a pattern backtrack quadratically.
  it.each([
    ['letters', 'x'.repeat(200_000)],
    ['digits', '1'.repeat(200_000)],
    ['digit groups', '12-'.repeat(70_000)],
    ['dotted words', 'a.'.repeat(100_000)],
    ['near-emails', 'a@b'.repeat(70_000)],
    ['spaced digits', '1234 '.repeat(40_000)],
  ])('masks 200K characters of %s quickly', (_name, text) => {
    const started = performance.now()
    maskPii(text, new PiiVault(), { customTerms: ['홍길동'] })
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('still finds a long e-mail address and one at the end of a long run', () => {
    const local = 'a'.repeat(80)
    expect(kinds(`${local}@example.com`)).toEqual([`email:${local}@example.com`])
    expect(kinds(`${'x'.repeat(10_000)} hong@example.com`)).toEqual(['email:hong@example.com'])
  })
})

describe('identifiers that overlap a custom term', () => {
  it.each([
    ['담당자 hong.gildong@acme.co.kr', ['acme'], '담당자 [이메일-1]'],
    ['담당자 kim2024@naver.com', ['kim'], '담당자 [이메일-1]'],
    ['acme 010-1234-5678', ['acme 010'], '[전화번호-1]'],
    ['고객 kim@a.co 님', ['고객 kim@a.co 님'], '[지정어-1]'],
  ])('%s', (text, customTerms, masked) => {
    const vault = new PiiVault()
    const result = maskPii(text, vault, { customTerms })
    expect(result.text).toBe(masked)
    expect(restorePii(result.text, vault)).toBe(text)
  })

  it('a kind that is off does not hide one that is on', () => {
    expect(maskPii('국민은행 110-12-34567', new PiiVault(), { kinds: new Set(['account']) }).text).toBe('국민은행 [계좌번호-1]')
  })
})
