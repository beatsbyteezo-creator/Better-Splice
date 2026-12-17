<div align="center">
  <img src="assets/better-splice.png" width="76" alt="">
  <h1>Better Splice</h1>
  <p>Explore packs, ouça prévias e leve WAVs direto para sua DAW.</p>
  <p>
    <a href="https://github.com/beatsbyteezo-creator/Better-Splice/releases/latest"><strong>Baixar para Windows</strong></a>
    · <a href="#o-que-você-pode-fazer">Recursos</a>
    · <a href="CHANGELOG.md">Novidades</a>
  </p>
  <p>Windows 10 e 11 · x64 · Atualizações pelo app</p>
</div>

![Tela inicial do Better Splice em preto, com busca, gêneros e capas de packs](docs/screenshots/inicio.png)

## O que você pode fazer

- **Encontre o som.** Busque samples e packs, explore lançamentos e filtre por instrumento, gênero, BPM, tonalidade ou tipo.
- **Vá direto ao pack.** Clique na capa de um sample nos resultados para abrir o pack completo e volte à busca quando quiser.
- **Escute e compare.** Clique na forma de onda para avançar na prévia. Favoritos e tocados recentemente ajudam a retomar uma busca.
- **Leve para a DAW.** Baixe a prévia em WAV de 24 bits ou arraste pela forma de onda ou pelo nome. O app preserva a duração decodificada dos loops e ajusta o início de samples avulsos identificados como one-shots.
- **Organize seus arquivos.** Escolha a pasta de destino e encontre as exportações por categoria no disco ou pelo histórico no app.

### Dentro de um pack

![Pack aberto com filtros, formas de onda, botão Baixar WAV e player fixo](docs/screenshots/pack.png)

## Instalação e atualização

1. Abra a [release mais recente](https://github.com/beatsbyteezo-creator/Better-Splice/releases/latest) e baixe o arquivo `Better-Splice-Setup-<versão>-x64.exe`.
2. Execute o instalador e abra o Better Splice pelo menu Iniciar.
3. Use o catálogo público ou entre na sua conta pela janela oficial do Splice para acessar o conteúdo disponível na sua sessão.

Quando houver uma atualização, o app mostra o aviso e oferece **Atualizar agora**. O app reinicia ao concluir a instalação.

## Sobre o áudio

Os WAVs são exportados a partir das **prévias** disponibilizadas pelo Splice. A duração e a qualidade dependem da prévia recebida. Use o Splice para acessar os arquivos originais conforme sua conta e licença.

Better Splice é um projeto independente, sem afiliação com o Splice. [Relatar um problema](https://github.com/beatsbyteezo-creator/Better-Splice/issues)

## Desenvolvimento

Com Node.js 24, rode:

```sh
npm ci
npm start
```

`npm run build:win` gera o instalador NSIS, o manifesto `latest.yml` e o blockmap na pasta `release/`. O workflow do GitHub Actions publica a versão quando recebe uma tag `vX.Y.Z` que corresponda à versão do pacote. [Workflow de publicação](.github/workflows/release.yml)
