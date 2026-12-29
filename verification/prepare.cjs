const fs = require('node:fs')
const path = require('node:path')
const [root, home, selection] = process.argv.slice(2)
const join = (...parts) => path.join(root, ...parts)
const mkdir = (dir) => fs.mkdirSync(dir, {recursive:true, mode:0o700})
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value), {mode:0o600})
for (const dir of ['data', 'bin', 'project', 'tmp', 'claude', 'codex', 'runtime', 'config', 'cache', 'state', 'share']) mkdir(join(dir))
mkdir(home)
fs.copyFileSync(path.join(__dirname, 'codex.py'), join('bin', 'codex-fixture.py'))
fs.chmodSync(join('bin', 'codex-fixture.py'), 0o700)
fs.writeFileSync(join('bin','codex'), `#!/bin/bash
dir=\$(dirname "$0")
case " $* " in
  *" app-server "*|*" --version "*) ;;
  *) printf '%s\\n' "\${CODEX_HOME:-}" >> "$dir/terminal-homes" ;;
esac
exec "$dir/codex-fixture.py" "$@"
`, {mode:0o700})
fs.writeFileSync(join('bin', 'claude'), `#!/bin/bash
case "$*" in
  *--version*) echo "2.1.99 (Claude Code)" ;;
  *"auth status"*) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"claude-fixture@example.invalid","subscriptionType":"max"}' ;;
  *) echo "Offline Claude fixture" ;;
esac
`, {mode:0o700})
const now = Date.now()
const metadata = {createdAt:now, updatedAt:now, lastAuthenticatedAt:now}
function codexAuth(dir, letter) {
  mkdir(dir)
  const token = 'e30.' + Buffer.from(JSON.stringify({email:`codex-${letter}@example.invalid`, exp:Math.floor(now/1000)+86400})).toString('base64url') + '.fixture'
  write(path.join(dir,'auth.json'), {auth_mode:'chatgpt',last_refresh:new Date(now).toISOString(),tokens:{access_token:token,id_token:token,refresh_token:'fixture',account_id:`fixture-${letter}`}})
  fs.writeFileSync(path.join(dir,'config.toml'), 'chatgpt_base_url = "http://127.0.0.1:1"\n')
}
codexAuth(join('codex'), 'system')
if (process.platform === 'linux') codexAuth(path.join(home,'.codex'), 'system')
const codexManagedAccounts = ['a','b'].map(letter => {
  const id = 'codex-' + letter
  const managedHomePath = join('data','codex-accounts',id,'home')
  codexAuth(managedHomePath, letter)
  fs.writeFileSync(path.join(managedHomePath,'.orca-managed-home'), id+'\n')
  return {id,email:id+'@example.invalid',managedHomePath,managedHomeRuntime:'host',providerAccountId:'fixture-'+letter,...metadata}
})
const claudeManagedAccounts = (selection==='codex-only' ? [] : ['a','b']).map(letter => {
  const id = 'claude-' + letter
  const managedAuthPath = join('data','claude-profiles',id,'home')
  mkdir(managedAuthPath)
  write(path.join(managedAuthPath,'.credentials.json'), {claudeAiOauth:{accessToken:'fixture-'+letter,refreshToken:'fixture',expiresAt:now+86400000,scopes:['user:inference'],subscriptionType:'max'}})
  write(path.join(managedAuthPath,'.claude.json'), {oauthAccount:{emailAddress:id+'@example.invalid',accountUuid:id,organizationUuid:'fixture-organization'}})
  return {id,email:id+'@example.invalid',managedAuthPath,managedAuthRuntime:'host',authMethod:'subscription-oauth',...metadata}
})
write(join('data','orca-data.json'), {settings:{codexManagedAccounts,claudeManagedAccounts,activeCodexManagedAccountId:selection==='system'?null:'codex-a',activeClaudeManagedAccountId:selection==='system'||selection==='codex-only'?null:'claude-a',experimentalSharedCodexServers:false,experimentalSharedCodexServersUserSet:true}})
