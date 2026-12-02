# Better Splice

Aplicativo desktop para explorar packs do Splice e ouvir prévias de samples. Inclui favoritos, histórico, volume persistente e organização das prévias em subpastas por categoria. O acesso aos resultados depende das páginas que o Splice disponibiliza para a sessão. Este é um projeto independente, sem afiliação com o Splice.

## Instalar no Windows

Baixe `Better-Splice-Setup-<versão>-x64.exe` na [página de releases](https://github.com/beatsbyteezo-creator/Better-Splice/releases/latest). O instalador inclui o runtime e foi configurado para instalação por usuário em Windows 10 e 11 x64. O app procura novas versões no GitHub Releases. Quando encontrar uma, clique em **Atualizar agora** para acompanhar o download e instalar com reinício automático.

## Desenvolvimento e publicação

Com Node.js, execute `npm ci` e `npm start`. Rode `npm run build:win` para gerar o instalador NSIS, `latest.yml` e o blockmap em `release`.

Para publicar uma atualização, incremente a versão em `package.json` e no lockfile, atualize `CHANGELOG.md` e publique uma tag `vX.Y.Z` que corresponda à versão. O workflow de release compila para Windows e publica a versão no GitHub Releases.
