// The desktop's tests of its pasted-key rule (mousse tests/secrets/secretShapes.test.ts), kept as shared vectors.
import { expect, it } from 'vitest'
import { pastedSecretShape, unmistakableCredential, pastedSecretValue, pastedSecretReplacement, withoutPastedSecret } from '../../src/ui/lib/secretShapes'
const a = 'A'.repeat(48)
const aws = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
const pem = '-----BEGIN PRIVATE KEY-----\nMIIabc==\n-----END PRIVATE KEY-----'
// Each row names the exact replaced span; surrounding prose is never part of a kept value.
const shapes: Array<[string, string, string]> = [
  [`sk-${a}`, `sk-${a}`, 'OPENAI_API_KEY'],
  [`sk-ant-${a}`, `sk-ant-${a}`, 'ANTHROPIC_API_KEY'], [`sk-or-${a}`, `sk-or-${a}`, 'OPENROUTER_API_KEY'],
  ...['sk_live_', 'rk_live_', 'sk_test_', 'rk_test_'].map(prefix => [prefix+a, prefix+a, 'STRIPE_SECRET_KEY'] as [string,string,string]),
  ...['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_'].map(prefix => [prefix+a, prefix+a, 'GITHUB_TOKEN'] as [string,string,string]),
  
  ...['AKIA', 'ASIA'].flatMap(prefix => [' ', '\n', '\naws_secret_access_key=', ' aws_secret_access_key: '].map(separator => [prefix+'1234567890123456'+separator+aws, prefix+'1234567890123456'+separator+aws, 'AWS_SECRET_ACCESS_KEY'] as [string,string,string])),
  [`aws_secret_access_key = ${aws}`, `aws_secret_access_key = ${aws}`, 'AWS_SECRET_ACCESS_KEY'],
  ...['xoxa-', 'xoxb-', 'xoxp-', 'xoxr-', 'xoxs-'].map(prefix => [prefix+a, prefix+a, 'SLACK_TOKEN'] as [string,string,string]),
  ['AIza'+'A'.repeat(35), 'AIza'+'A'.repeat(35), 'GOOGLE_API_KEY'], ['ya29.'+a, 'ya29.'+a, 'GOOGLE_OAUTH_TOKEN'],
  ...Object.entries({ 'glpat-':'GITLAB_TOKEN','whsec_':'STRIPE_WEBHOOK_SECRET','gsk_':'GROQ_API_KEY','GOCSPX-':'GOOGLE_CLIENT_SECRET' }).map(([prefix,name]) => [prefix+a,prefix+a,name] as [string,string,string]),
  ['SG.'+'A'.repeat(22)+'.'+a,'SG.'+'A'.repeat(22)+'.'+a,'SENDGRID_API_KEY'],
  ['123456789:AA'+'A'.repeat(30),'123456789:AA'+'A'.repeat(30),'TELEGRAM_BOT_TOKEN'],
  ['npm_'+'A'.repeat(36),'npm_'+'A'.repeat(36),'NPM_TOKEN'],
  ['hf_'+a,'hf_'+a,'HUGGING_FACE_TOKEN'],
  ['re_123abcDE_4fGhIjKlMnOpQrStUvWx','re_123abcDE_4fGhIjKlMnOpQrStUvWx','RESEND_API_KEY'],
  ['RESEND_API_KEY=re_Hn5dK2pQ_7aXbYcZdWeVfUgTh3kLm now','re_Hn5dK2pQ_7aXbYcZdWeVfUgTh3kLm','RESEND_API_KEY'],
  ['Authorization: Bearer eyJabc.def.ghi','Authorization: Bearer eyJabc.def.ghi','API_KEY'],
  ['https://hooks.slack.com/services/T123/B456/abc123','https://hooks.slack.com/services/T123/B456/abc123','SLACK_WEBHOOK_URL'],
  ['https://discord.com/api/webhooks/123456/abc123','https://discord.com/api/webhooks/123456/abc123','DISCORD_WEBHOOK_URL'],
  ['postgres://me:password@example.com/db','postgres://me:password@example.com/db','DATABASE_URL'],
  ['read https://example.com?api_key=aB3dE5fG7hI9jK1mN2pQ4rS6tU8vW0xY please','https://example.com?api_key=aB3dE5fG7hI9jK1mN2pQ4rS6tU8vW0xY','API_KEY'],
  ['https://me:password@example.com','https://me:password@example.com','API_KEY'],
  [pem+'\nThanks',pem,'PRIVATE_KEY'],
  ['-----BEGIN PRIVATE KEY-----\nMIIabc==\n\nThanks','-----BEGIN PRIVATE KEY-----\nMIIabc==','PRIVATE_KEY'],
  ['-----BEGIN PRIVATE KEY-----\nMIIabc==\nnow deploy please','-----BEGIN PRIVATE KEY-----\nMIIabc==','PRIVATE_KEY'],
  ['-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n\nYWJjZA==\n-----END PGP PRIVATE KEY BLOCK-----\nThanks','-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n\nYWJjZA==\n-----END PGP PRIVATE KEY BLOCK-----','PRIVATE_KEY'],
  [`OPENAI_KEY_sk-${a}`,`sk-${a}`,'OPENAI_API_KEY'],
  [`sk-${a} ghp_${a}`,`sk-${a}`,'OPENAI_API_KEY'],
  [`sk-${a} https://me:password@example.com`,`sk-${a}`,'OPENAI_API_KEY']
]
it.each(shapes)('selects the complete credential span and its service: %s', (text, span, name) => {
  const start = text.indexOf(span)
  expect(pastedSecretShape(text)).toEqual({ start, end: start+span.length, name })
})
it.each(['a'.repeat(64), '4fad019e-422c-4a1b-8f54-284951a51f37', 'a'.repeat(40), 'Please check the release', 'eyJabc.def.ghi', 'Bearer eyJabc.def.ghi', 'sk-learn-compatible-estimator', 'https://example.com/blog/sk-hynix-earnings-report-2026', ...['sort_key=price','pageToken=abc','favourite_monkey=bob','signature=short','sig=x'].map(query=>'https://example.com?'+query)])('does not offer for ordinary text: %s', text => expect(pastedSecretShape(text)).toBeUndefined())
it.each([
  'a-'.repeat(32700)+'://example.com/?pageToken=abc',
  'https://example.com/'+'.'.repeat(65000)+'x'
])('checks a pathological 64 KB draft with a generous latency budget', text => {
  const start=performance.now()
  expect(pastedSecretShape(text)).toBeUndefined()
  expect(performance.now()-start).toBeLessThan(1000)
})

// Only the phone takes a key out of the words around it.
const AWS_ID = 'AKIAIOSFODNN7EXAMPLE'
const cut = '-----BEGIN PRIVATE KEY-----\nMIIabc=='
it.each([
  // The two halves of an AWS key, with somebody's words between them.
  [`Use ${AWS_ID} for the nightly copy, its secret is ${aws} until Friday`, 'Use  for the nightly copy, its secret is  until Friday'],
  [`${aws} goes with ${AWS_ID}. Mind sk-learn.`, ' goes with . Mind sk-learn.'],
  [`${AWS_ID} then ${aws}, again ${aws}`, ' then , again '],
  // The name of a value goes with it.
  [`[nightly]\naws_access_key_id = ${AWS_ID}\nregion = eu-west-1\naws_secret_access_key = ${aws}\nThanks`, '[nightly]\n\nregion = eu-west-1\n\nThanks'],
  [`aws_access_key_id=${AWS_ID}\naws_secret_access_key=${aws}`, ''],
  // A key block that lost its end, words, and a whole one after them.
  [`Old one:\n${cut}\nthis one is gone, use:\n\n${pem}\nThanks`, 'Old one:\nthis one is gone, use:\nThanks'],
  [`Old one:\n${cut}\nthis one is gone, use:\nMIIE ABCD EFGH a9Q=\n${pem}`, 'Old one:\nthis one is gone, use:'],
  [`${cut}\nNote: use the new one.\n${pem}`, 'Note: use the new one.'],
  // Its last line may look like a word.
  [`${cut}\nQzab\nNote: use the new one.\n${pem}`, 'Note: use the new one.'],
  [`-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\nComment: made for the nightly copy\n\nYWJjZA==\nsend this one:\n-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nYWJjZA==\n-----END PGP PRIVATE KEY BLOCK-----`, 'send this one:'],
  [`${pem}\nThanks`, '\nThanks'],
  // A whole block goes whole, also one in groups of letters that look like words.
  ['-----BEGIN PRIVATE KEY-----\nMIIE ABCD EFGH a9Q=\n-----END PRIVATE KEY-----', ''],
  ['-----BEGIN PRIVATE KEY-----\nabcd efgh ijkl mnop\n-----END PRIVATE KEY-----\nThanks', '\nThanks'],
  ['-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n\nMIIE vQIB ADAN Bgkq hkiG 9w0B\n> Zx9abc==\n-----END RSA PRIVATE KEY-----', ''],
  // Every other shape is one piece.
  [`use sk-${a} now, or sk-${a}`, 'use  now, or '],
  ['ask https://me:password@example.com/now please', 'ask  please'],
])('takes only the key out of %j', (text, left) => {
  expect(withoutPastedSecret(text, pastedSecretShape(text)!)).toBe(left)
})

it('keeps the adjacent secret even when it precedes the AWS ID on the same line',()=>{
  const text=aws+' AKIAIOSFODNN7EXAMPLE'
  expect(pastedSecretShape(text)).toEqual({start:0,end:text.length,name:'AWS_SECRET_ACCESS_KEY'})
})

// Master's action fence is deliberately broader than the composer offer.
it.each<readonly [string, boolean]>([
 ...['svcacct-','admin-','None-','proj-',''].map(prefix=>['sk-'+prefix+'Z'.repeat(30),true] as const),
 ['sk-'+'a'.repeat(16),true], ['sk-'+'a'.repeat(32),true],
 ...['private_token','refresh_token','sessionToken','pwd','passwd','access_key','secret_key','id_token','auth_token','authorization','credentials','X-Amz-Signature','X-Goog-Signature'].map(name=>['https://example.com?'+name+'=abc',true] as const),
 ['Authorization: Bearer eyJabc.def.ghi',false],['npm_config_global_prefix',false],['https://example.com?auth=login',false],['glpat-'+'A'.repeat(30),false]
])('preserves master action credential result for %s',(text,result)=>expect(unmistakableCredential(text)).toBe(result))
const id='AKIAIOSFODNN7EXAMPLE'
const awsFormats=[
 `Access key ID,Secret access key\n${id},${aws}`,
 `{"AccessKeyId":"${id}","SecretAccessKey":"${aws}"}`,
 `AWS_ACCESS_KEY_ID="${id}"\nAWS_SECRET_ACCESS_KEY="${aws}"`,
 `AWS Access Key ID [None]: ${id}\nAWS Secret Access Key [None]: ${aws}`,
 `id is ${id} and secret is ${aws}`,
 `${aws}  \n  ${id}`,
 `aws_secret_access_key = ${aws}\n${id}`
]
it.each(awsFormats)('keeps AWS secret in its complete paste format: %s',text=>{
 const shape=pastedSecretShape(text)!
 expect(shape?.name).toBe('AWS_SECRET_ACCESS_KEY')
 expect(text.slice(shape.start,shape.end)).toContain(aws)
})
it.each([id,`commit ${'a'.repeat(40)} ${id}`,'npm_config_global_prefix','npm_package_devDependencies_typescript','hf_hub_download_and_cache_files','https://example.com?auth=login','https://example.com?password=forgot','https://www.google.com/maps/embed/v1/place?key=AIza'+'A'.repeat(35)])('does not offer a public ID or ordinary token-shaped text: %s',text=>expect(pastedSecretShape(text)).toBeUndefined())
it.each(['svcacct','admin'])('offers for OpenAI %s keys',prefix=>expect(pastedSecretShape('sk-'+prefix+'-'+'A'.repeat(48))?.name).toBe('OPENAI_API_KEY'))
it.each(['#access_token=','?X-Amz-Signature=','?X-Goog-Signature='])('keeps the whole signed or OAuth URL: %s',part=>{
 const text='https://example.com/path'+part+'aB3dE5fG7hI9jK1mN2pQ4rS6tU8vW0xY'
 expect(pastedSecretShape(text)).toEqual({start:0,end:text.length,name:'API_KEY'})
})

it('scales the long URL token walk across two sizes',()=>{
 const once=(n:number)=>{const text='https://example.com/'+'.'.repeat(n)+'x';const start=performance.now();for(let i=0;i<5;i++) pastedSecretShape(text);return performance.now()-start}
 // Warmed up, then the best of five runs of each size: a busy machine slows some runs, not the shape of the walk. A
 // size four times as large takes about four times as long when the walk is linear and sixteen times when it is
 // quadratic, so the line drawn at eight tells them apart with room for a loaded machine.
 const measure=(n:number)=>Math.min(once(n),once(n),once(n),once(n),once(n))
 once(16000)
 const small=measure(16000),large=measure(64000)
 expect(large).toBeLessThan(1000)
 expect(large).toBeLessThan(Math.max(small,1)*8)
})

it.each([
 `path ${'P'.repeat(40)} then ${id} ${aws}`,
 `older ${'B'.repeat(40)} ${'context '.repeat(8)}${id} secret is ${aws}`,
 ...['aws_secret_access_key','AWS_SECRET_ACCESS_KEY','SecretAccessKey'].map(label=>`older ${'B'.repeat(40)} ${id} ${'C'.repeat(40)} "${label}":"${aws}"`),
 `"SecretAccessKey":"${aws}" older ${'B'.repeat(40)} ${id}`
])('prefers the labelled AWS secret, otherwise the nearest token: %s',text=>{
 const shape=pastedSecretShape(text)!
 const span=text.slice(shape.start,shape.end)
 expect(pastedSecretValue(span)).toBe(aws)
 const replaced=text.slice(0,shape.start)+pastedSecretReplacement(span,'AWS_SECRET_ACCESS_KEY')+text.slice(shape.end)
 expect(replaced).toContain(id)
 expect(replaced).not.toContain(aws)
 if(text.includes('B'.repeat(40))) expect(replaced).toContain('B'.repeat(40))
})

// Resend keys are `re_<id>_<secret>`; snake_case words that start with `re_` are not.
it.each(['re_test_mode', 're_render_done', 'call re_try_after_timeout_handler', 'pre_abcdefgh_abcdefghijklmnopqr', 're_abc_abcdefghijklmnopqrstu', 're_abcdefgh_abcdefghijklmnopqrstu_more'])('does not take %s for a Resend key', text => {
  expect(pastedSecretShape(text)).toBeUndefined()
})
