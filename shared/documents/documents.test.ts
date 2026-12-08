import { describe, expect, it } from 'vitest'
import { inflateRawSync } from 'node:zlib'
import { zip } from './zip.fixture'
import { listZipEntries, readZipTexts, ZipError, type InflateRaw } from './zip'
import { decodeXmlEntities, extractDocx, extractHwpx, extractXlsx, formatExtractedDocument, DocumentFormatError } from './office'

const inflate: InflateRaw = async (data, maxBytes) => new Uint8Array(inflateRawSync(data, { maxOutputLength: maxBytes }))

describe('zip', () => {
  it('lists and reads deflated and stored entries', async () => {
    for (const store of [false, true]) {
      const bytes = zip({ 'a.xml': '<a>가나다</a>', 'b/c.xml': 'x' }, { store })
      expect(listZipEntries(bytes).map((e) => e.name)).toEqual(['a.xml', 'b/c.xml'])
      const texts = await readZipTexts(bytes, (n) => n === 'a.xml', inflate)
      expect([...texts]).toEqual([['a.xml', '<a>가나다</a>']])
    }
  })

  it('refuses what is not a zip, and encrypted entries', async () => {
    expect(() => listZipEntries(new TextEncoder().encode('%PDF-1.7 not a zip'))).toThrow(ZipError)
    await expect(readZipTexts(zip({ 'a.xml': 'x' }, { encrypt: true }), () => true, inflate)).rejects.toThrow('암호화')
  })

  it('refuses a central directory outside the file', () => {
    const bytes = zip({ 'a.xml': 'x' })
    new DataView(bytes.buffer).setUint32(bytes.length - 6, 0x7fffffff, true)
    expect(() => listZipEntries(bytes)).toThrow(ZipError)
  })
})

describe('office documents', () => {
  it('decodes XML entities, including numeric ones', () => {
    expect(decodeXmlEntities('&lt;제1조&gt; &amp; &#44032;&#xAC00; &bogus;')).toBe('<제1조> & 가가 &bogus;')
  })

  it('extracts DOCX paragraphs, table cells, tabs and footnotes in order', async () => {
    const body = `<?xml version="1.0"?><w:document><w:body>
      <w:p><w:r><w:t>처분청: </w:t></w:r><w:r><w:t xml:space="preserve">○○세무서장</w:t></w:r></w:p>
      <w:p/>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>세목</w:t></w:r><w:r><w:tab/><w:t>종합소득세</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:t>고지세액 1,000,000원</w:t><w:br/><w:t>납부기한 2026. 3. 31.</w:t></w:r></w:p>
    </w:body></w:document>`
    const notes = '<w:footnotes><w:footnote><w:p><w:r><w:t>국세기본법 제47조의3</w:t></w:r></w:p></w:footnote></w:footnotes>'
    const doc = await extractDocx(zip({ 'word/document.xml': body, 'word/footnotes.xml': notes }), inflate)
    expect(doc.sections).toEqual([
      { label: '본문', items: ['처분청: ○○세무서장', '세목\t종합소득세', '고지세액 1,000,000원\n납부기한 2026. 3. 31.'] },
      { label: '각주', items: ['국세기본법 제47조의3'] },
    ])
    expect(formatExtractedDocument('고지서.docx', doc)).toContain('[¶3] 고지세액 1,000,000원')
    expect(formatExtractedDocument('고지서.docx', doc)).toContain('## 각주\n\n[¶4] 국세기본법 제47조의3')
  })

  it('requires the DOCX body', async () => {
    await expect(extractDocx(zip({ 'word/styles.xml': '<x/>' }), inflate)).rejects.toThrow(DocumentFormatError)
  })

  it('extracts HWPX sections in numeric order', async () => {
    const section = (text: string) => `<hs:sec><hp:p><hp:run><hp:t>${text}</hp:t></hp:run></hp:p><hp:p><hp:run><hp:t>둘째</hp:t><hp:lineBreak/><hp:t>줄</hp:t></hp:run></hp:p></hs:sec>`
    const doc = await extractHwpx(zip({
      'mimetype': 'application/hwp+zip',
      'Contents/section10.xml': section('열한째 구역'),
      'Contents/section0.xml': section('첫 구역 &amp; 시작'),
      'Contents/section1.xml': section('둘째 구역'),
    }), inflate)
    expect(doc.sections.map((s) => s.label)).toEqual(['구역 1', '구역 2', '구역 11'])
    expect(doc.sections[0].items).toEqual(['첫 구역 & 시작', '둘째\n줄'])
    await expect(extractHwpx(zip({ 'mimetype': 'x' }), inflate)).rejects.toThrow(DocumentFormatError)
  })

  it('extracts XLSX cells with their references, shared strings and booleans', async () => {
    const doc = await extractXlsx(zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="매출 &amp; 비용" sheetId="1" r:id="rId1"/><sheet name="빈 시트" sheetId="2" r:id="rId9"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>거래처</t></si><si><r><t>금</t></r><r><t>액</t></r></si><si><t/></si><si><t>㈜가나</t></si></sst>',
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
        <row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><f>SUM(B4:B9)</f><v>1500000</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" t="inlineStr"><is><t>메모</t></is></c></row>
      </sheetData></worksheet>`,
    }), inflate)
    expect(doc.sections).toEqual([{ label: "시트 '매출 & 비용'", items: ['1행: A1=거래처 | B1=금액', '3행: A3=㈜가나 | B3=1500000 | C3=TRUE | D3=메모'] }])
    expect(doc.warnings[0]).toContain("'빈 시트'")
    const md = formatExtractedDocument('장부.xlsx', doc)
    expect(md).toContain("## 시트 '매출 & 비용'\n\n1행: A1=거래처")
    expect(md).not.toContain('[¶')
  })

  it('states when a section has no text', () => {
    expect(formatExtractedDocument('a.pdf', { kind: 'pdf', sections: [{ label: 'p.1', items: [] }], warnings: ['스캔본'] }))
      .toBe('# a.pdf — 추출 텍스트\n\n> 스캔본\n\n## p.1\n\n(텍스트 없음)\n')
  })

  it('stays linear on large inputs', async () => {
    const paragraphs = Array.from({ length: 20000 }, (_, i) => `<w:p><w:r><w:t>문단 ${i} &amp; 내용</w:t></w:r></w:p>`).join('')
    const started = performance.now()
    const doc = await extractDocx(zip({ 'word/document.xml': `<w:document><w:body>${paragraphs}</w:body></w:document>` }), inflate)
    expect(doc.sections[0].items).toHaveLength(20000)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
