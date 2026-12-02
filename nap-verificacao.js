/* ============================================================
   VERIFICAÇÃO DE NAP

   A auditoria de diretórios tem um item chamado "NAP idêntico em todos os
   perfis", com a observação de que divergência é o erro nº 1. Esse item era
   um checkbox: para marcá-lo honestamente alguém tinha que abrir oito abas,
   ler oito fichas e comparar telefone, endereço e CEP caractere por
   caractere. Na prática ninguém abre oito abas todo trimestre, então o
   checkbox media a disposição da pessoa, não o dado do cliente.

   Agora o robô compara. O telefone do Google é um número, o telefone do
   site é um número, e comparar dois números é trabalho de máquina.

   ── O Google é a régua ──────────────────────────────────────────────
   Alguém precisa ser a referência, senão a comparação devolve "estes dois
   são diferentes" sem dizer qual arrumar. É a ficha do Google Meu Negócio,
   porque é a ficha que decide o ranqueamento local e a única que o app lê
   por API, sem ninguém digitar.

   Quando TODAS as fontes discordam do Google no mesmo campo, o painel diz
   que o provável errado é a ficha do Google. Cinco fontes discordando da
   sexta é informação sobre a sexta.

   ── O que sai em vermelho e o que sai em cinza ──────────────────────
   Vermelho é valor diferente: outro número, outro CEP, outra rua. Cinza é o
   mesmo valor escrito de outro jeito, "Rua" e "R.", "36500-000" e
   "36500000". A auditoria dela pede caractere por caractere, então a
   diferença de escrita aparece, mas não disputa atenção com o que faz o
   cliente perder a ligação.

   "Não consegui ler" nunca vira "está errado". Diretório brasileiro
   bloqueia robô com frequência, e um 403 de anti-bot já fez o auditor de
   site anunciar que um site perfeito estava quebrado.

   Nada aqui escreve em perfil nenhum. O robô mede e mostra a prova.

   Ver src/lib/nap.ts, src/lib/nap-coleta.ts e src/app/api/nap/route.ts no
   nolimits-reviews.
   ============================================================ */

const NAP_API = 'https://nolimits-reviews.vercel.app/api/nap';

/* Vermelho é só para 'divergente'. 'incompleto' é a fonte diferindo do
   Google só no detalhe, sem contradizê-lo: o endereço sem o complemento, o
   endereço com um ponto de referência a mais, o nome encurtado. Tem
   conserto e não manda ninguém para o lugar errado, então sai em amarelo. Na primeira rodada real, sem essa distinção, metade da carteira
   saía vermelha, e vermelho que aparece sempre deixa de ser lido. */
const NAP_ROTULO = {
  igual: 'igual',
  formatacao: 'só a escrita',
  incompleto: 'só o detalhe',
  divergente: 'divergente',
  ausente: 'não achei',
  nao_li: 'sem régua',
};

/* Nome do campo na régua, para montar a tabela do topo. */
const NAP_CAMPOS_REGUA = [
  ['nome', 'Nome'],
  ['telefone', 'Telefone'],
  ['endereco', 'Endereço'],
  ['cep', 'CEP'],
  ['cidade', 'Cidade'],
  ['site', 'Site'],
  ['categoria', 'Categoria'],
];

const Nap = {
  /* A carteira inteira, pela última leitura gravada de cada cliente. */
  carteira: { estado: 'nao_carregado', clientes: [], total: 0, verificados: 0, semGoogle: 0, faltaram: 0, pulados: 0, erro: '' },

  /* clienteId -> { estado, dados, diretorios, catalogo, erro }
     estado: 'nao_carregado' | 'carregando' | 'rodando' | 'ok' | 'nunca'
             | 'sem_perfil' | 'erro' */
  porCliente: {},

  catalogo: {},

  /* id do diretório -> o que o robô consegue ler lá. Medido pelo servidor,
     não chutado aqui. Ver LEITURA_NAP em src/lib/nap-coleta.ts. */
  leitura: {},

  estadoDe(clienteId) {
    return this.porCliente[clienteId] || { estado: 'nao_carregado' };
  },

  /* O cliente daqui tem id do Asaas, o perfil lá tem id do BusinessProfile.
     O vínculo já está escrito e conferido em relatorio-gmb.js, então é de lá
     que ele vem: uma segunda tabela de vínculo discordaria da primeira na
     primeira vez que alguém atualizasse só uma. */
  perfilDe(clienteId) {
    if (typeof RELATORIO_PERFIS !== 'object') return null;
    return RELATORIO_PERFIS[clienteId] || null;
  },

  async pedir(caminho, opcoes = {}) {
    if (!sb) throw new Error('Exige o Supabase conectado.');
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('Entre com seu acesso para ver a verificação.');

    const r = await fetch(`${NAP_API}${caminho}`, {
      ...opcoes,
      headers: {
        ...(opcoes.headers || {}),
        Authorization: `Bearer ${session.access_token}`,
        ...(opcoes.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!r.ok) {
      if (r.status === 401) throw new Error('Sessão expirada. Saia e entre de novo.');
      const corpo = await r.json().catch(() => ({}));
      throw new Error(corpo.erro || `Falha ao buscar (${r.status}).`);
    }
    return r.json();
  },

  /* ---------- carteira ---------- */

  async carregarCarteira(agora = false) {
    const c = this.carteira;
    if (!agora && (c.estado === 'carregando' || c.estado === 'rodando' || c.estado === 'ok')) return;

    c.estado = agora ? 'rodando' : 'carregando';
    renderizarNapCarteira();

    try {
      const corpo = await this.pedir(agora ? '?agora=1' : '');
      c.clientes = Array.isArray(corpo.clientes) ? corpo.clientes : [];
      c.total = corpo.totalPerfis || 0;
      c.verificados = corpo.verificados || 0;
      c.semGoogle = corpo.semGoogle || 0;
      c.faltaram = corpo.faltaram || 0;
      c.pulados = corpo.pulados || 0;
      c.erro = '';
      c.estado = corpo.aindaNaoVerificado ? 'nunca' : 'ok';
      if (corpo.catalogo) this.catalogo = corpo.catalogo;
      if (corpo.leitura) this.leitura = corpo.leitura;
    } catch (e) {
      c.erro = e.message || 'Falha ao verificar o NAP.';
      /* Resultado que já estava na tela não é jogado fora por causa de uma
         falha de releitura. Mesma regra da conferência de perfis. */
      c.estado = c.clientes.length ? 'ok' : 'erro';
    }
    renderizarNapCarteira();
  },

  /* ---------- um cliente ---------- */

  async carregarCliente(clienteId, agora = false) {
    const atual = this.estadoDe(clienteId);
    if (!agora && (atual.estado === 'carregando' || atual.estado === 'rodando' || atual.estado === 'ok')) return;

    const perfil = this.perfilDe(clienteId);
    if (!perfil) {
      this.porCliente[clienteId] = {
        estado: 'sem_perfil',
        erro: 'Este cliente não está vinculado a um perfil no app de avaliações. O vínculo fica em relatorio-gmb.js, e sem ele não há ficha do Google para servir de régua.',
      };
      renderizarDiretorios();
      return;
    }

    this.porCliente[clienteId] = { estado: agora ? 'rodando' : 'carregando' };
    renderizarDiretorios();

    try {
      const corpo = await this.pedir(`?businessId=${encodeURIComponent(perfil)}${agora ? '&agora=1' : ''}`);
      if (corpo.catalogo) this.catalogo = corpo.catalogo;
      if (corpo.leitura) this.leitura = corpo.leitura;
      this.porCliente[clienteId] = corpo.aindaNaoVerificado
        ? { estado: 'nunca', diretorios: corpo.diretorios || [] }
        : { estado: 'ok', dados: corpo, diretorios: corpo.diretorios || [] };
    } catch (e) {
      this.porCliente[clienteId] = { estado: 'erro', erro: e.message || 'Falha ao verificar o NAP.' };
    }
    renderizarDiretorios();
  },

  /* ---------- endereços dos perfis ---------- */

  async salvarDiretorios(clienteId, lista) {
    const perfil = this.perfilDe(clienteId);
    if (!perfil) return;

    const anterior = this.estadoDe(clienteId);
    this.porCliente[clienteId] = { ...anterior, salvando: true, erroSalvar: '' };
    renderizarDiretorios();

    try {
      const corpo = await this.pedir(`?businessId=${encodeURIComponent(perfil)}`, {
        method: 'PUT',
        body: JSON.stringify({ diretorios: lista }),
      });
      this.porCliente[clienteId] = { ...anterior, diretorios: corpo.diretorios || [], editando: false };
      renderizarDiretorios();
      /* Endereço novo cadastrado sem conferir é endereço que ninguém sabe
         se funciona. A rodada sai na hora, enquanto a pessoa ainda está
         olhando a tela onde digitou. */
      await this.carregarCliente(clienteId, true);
    } catch (e) {
      this.porCliente[clienteId] = { ...anterior, salvando: false, erroSalvar: e.message || 'Falha ao gravar.' };
      renderizarDiretorios();
    }
  },
};

/* ============================================================
   BLOCO DA CARTEIRA
   ============================================================ */

function napBotaoCarteira() {
  const e = Nap.carteira.estado;
  const ocupado = e === 'rodando' || e === 'carregando';
  return `<button type="button" class="posts-botao" id="napVerificarTudo" ${ocupado ? 'disabled' : ''}>
      ${e === 'rodando' ? 'Conferindo...' : 'Conferir a carteira'}
    </button>`;
}

/* Os dois valores de cada divergência, direto na lista da carteira.

   Antes aqui saía só "CEP, Endereço · em Site do cliente", que diz onde
   olhar e não diz o que está errado. Para ver os valores era preciso abrir a
   ficha do cliente, e quem não contratou diretórios locais não abre, porque
   a lista ao lado filtra esse cliente. Ou seja: justamente nos clientes em
   que a única divergência é Google contra site, o resumo não levava a lugar
   nenhum.

   O valor do Google vem primeiro porque ele é a régua. */
function napAchadosDaCarteira(linha) {
  const achados = Array.isArray(linha.achados) ? linha.achados : [];
  /* Leitura antiga, gravada antes de o servidor mandar os valores. Some em
     silêncio em vez de desenhar uma tabela vazia: a linha de cima já diz
     quais campos divergem, e a rodada seguinte traz os valores. */
  if (!achados.length) return '';

  const itens = achados.map(a => `
      <li class="nap-achado">
        <span class="nap-achado-campo">${escapar(a.campo)}</span>
        <span class="nap-achado-fonte">${escapar(a.fonte)}</span>
        <span class="nap-achado-par">
          <span class="nap-achado-lado"><em>Google</em> ${escapar(a.google || '(vazio)')}</span>
          <span class="nap-achado-lado nap-achado-aqui"><em>${escapar(a.fonte)}</em> ${escapar(a.aqui || '(vazio)')}</span>
        </span>
        ${a.nota ? `<span class="nap-achado-nota">${escapar(a.nota)}</span>` : ''}
      </li>`).join('');

  return `<ul class="nap-achados">${itens}</ul>`;
}

function renderizarNapCarteira() {
  const caixa = $('dirNap');
  if (!caixa) return;

  const c = Nap.carteira;

  if (c.estado === 'carregando') {
    caixa.innerHTML = '<div class="queda-aviso">Buscando a última verificação de NAP...</div>';
    return;
  }
  if (c.estado === 'rodando') {
    caixa.innerHTML = '<div class="queda-aviso">Comparando a ficha do Google com o site e os diretórios de cada cliente. Leva alguns minutos.</div>';
    return;
  }
  if (c.estado === 'erro') {
    caixa.innerHTML = `<div class="queda-aviso queda-aviso-erro">${escapar(c.erro)} ${napBotaoCarteira()}</div>`;
    napLigarBotaoCarteira();
    return;
  }
  if (c.estado === 'nunca') {
    caixa.innerHTML = `<div class="queda-aviso">
        O NAP dos clientes ainda não foi conferido. A verificação compara nome, endereço e telefone
        da ficha do Google com o site e com cada diretório cadastrado. ${napBotaoCarteira()}
      </div>`;
    napLigarBotaoCarteira();
    return;
  }
  if (c.estado !== 'ok') { caixa.innerHTML = ''; return; }

  const comDiv = c.clientes.filter(x => x.divergencias > 0);
  const semDiv = c.clientes.filter(x => x.divergencias === 0);
  const naoLidas = c.clientes.reduce((s, x) => s + (x.naoLidas || 0), 0);

  const dizMenos = c.clientes.reduce((s, x) => s + (x.incompletos || 0), 0);
  const rodape = [
    `${semDiv.length} de ${c.verificados} conferidos sem divergência`,
    dizMenos ? `${dizMenos} campo(s) diferindo só no detalhe` : '',
    naoLidas ? `${naoLidas} fonte(s) que não deu para ler` : '',
    c.semGoogle ? `${c.semGoogle} perfil(is) sem Google conectado, fora da conferência` : '',
    c.pulados ? `${c.pulados} já conferidos nas últimas 12 horas, mantidos` : '',
    c.faltaram ? `${c.faltaram} ficaram para a próxima rodada: clique de novo` : '',
  ].filter(Boolean).join(' · ');

  if (comDiv.length === 0) {
    caixa.innerHTML = `<div class="queda-aviso queda-aviso-ok">
        Nenhuma divergência de NAP nos ${c.verificados} clientes conferidos. ${escapar(rodape)} ${napBotaoCarteira()}
      </div>`;
    napLigarBotaoCarteira();
    return;
  }

  /* Quem contratou diretórios locais, que é quem aparece na lista ao lado.
     A verificação roda para a carteira inteira, porque NAP divergente entre
     o Google e o site é problema de qualquer cliente, tenha ele contratado
     diretórios ou não, e esconder isso seria esconder um achado de verdade.
     Mas a linha de quem não contratou NÃO abre a ficha: a lista ao lado
     filtra esse cliente, e o clique terminaria num painel em branco. */
  const contratantes = typeof Servicos === 'object' ? Servicos.comServico('dir') : [];

  const linhas = comDiv.map(x => {
    const clienteId = typeof quedaClientePorPerfil === 'function' ? quedaClientePorPerfil(x.businessId) : null;
    const cliente = clienteId && clientes ? clientes.find(k => k.id === clienteId) : null;
    const abre = !!cliente && contratantes.some(k => k.id === cliente.id);
    const nome = cliente ? cliente.nome : x.nome;
    const attr = abre ? ` data-cliente-id="${escapar(cliente.id)}"` : '';
    return `
      <div class="queda-item">
        <div class="queda-linha nap-linha${abre ? ' nap-linha-abre' : ''}"${attr}>
          <span class="queda-nome">${escapar(nome)}</span>
          <span class="queda-perda">${x.divergencias} divergência${x.divergencias > 1 ? 's' : ''}</span>
        </div>
        <div class="queda-acoes queda-acoes-grave">
          <p class="queda-veredito">${escapar(x.campos.join(', ') || 'campos não identificados')} · em ${escapar(x.fontes.join(', '))}</p>
          ${napAchadosDaCarteira(x)}
          ${x.aviso ? `<p class="nap-aviso-linha">${escapar(x.aviso)}</p>` : ''}
          <p class="nap-quando">Conferido ${escapar(auditoriaQuando(x.quando))}${x.naoLidas ? ` · ${x.naoLidas} fonte(s) não lida(s)` : ''}</p>
          ${!abre ? `<p class="nap-quando">${cliente
              ? 'Este cliente não tem diretórios locais contratados, então ele não aparece na lista ao lado. A divergência aqui é entre a ficha do Google e o site.'
              : 'Perfil sem cliente correspondente no app de gestão. O vínculo fica em relatorio-gmb.js.'}</p>` : ''}
        </div>
      </div>`;
  }).join('');

  caixa.innerHTML = `
    <div class="queda-bloco">
      <div class="posts-cabecalho">
        <h3 class="queda-titulo">NAP: ${comDiv.length} cliente${comDiv.length > 1 ? 's' : ''} com divergência</h3>
        ${napBotaoCarteira()}
      </div>
      ${c.erro ? `<p class="posts-erro">Não consegui reler agora: ${escapar(c.erro)} O que está abaixo é a leitura anterior.</p>` : ''}
      <p class="queda-nota">
        Nome, endereço e telefone da ficha do Google comparados com o site e com cada diretório cadastrado.
        Divergência de NAP é o erro nº 1 da citação local. ${escapar(rodape)}
      </p>
      <div class="queda-lista">${linhas}</div>
    </div>`;

  napLigarBotaoCarteira();
}

function napLigarBotaoCarteira() {
  const b = $('napVerificarTudo');
  if (b) b.addEventListener('click', () => Nap.carregarCarteira(true));
}

function napLigarCarteira() {
  const caixa = $('dirNap');
  if (!caixa || caixa.dataset.ligado) return;
  caixa.dataset.ligado = '1';
  caixa.addEventListener('click', e => {
    const alvo = e.target.closest('.nap-linha-abre');
    if (!alvo) return;
    const cliente = clientes?.find(k => k.id === alvo.dataset.clienteId);
    if (!cliente) return;
    dirCliente = cliente;
    renderizarListaClientesDir();
    renderizarDiretorios();
    $('dirConteudo')?.closest('.workflow-checklist')?.scrollTo({ top: 0 });
  });
}

/* ============================================================
   BLOCO DO CLIENTE
   ============================================================ */

function napMontarBloco(clienteId) {
  const e = Nap.estadoDe(clienteId);

  const bloco = document.createElement('div');
  bloco.className = 'gmb-bloco nap-bloco';

  const cab = document.createElement('div');
  cab.className = 'gmb-bloco-cabecalho';
  cab.innerHTML = `<h3>Verificação de NAP</h3>`;

  const contador = document.createElement('span');
  contador.className = 'gmb-contador';
  cab.appendChild(contador);
  bloco.appendChild(cab);

  const nota = document.createElement('p');
  nota.className = 'bloco-nota';
  bloco.appendChild(nota);

  if (e.estado === 'carregando' || e.estado === 'rodando') {
    contador.textContent = '...';
    nota.textContent = e.estado === 'rodando'
      ? 'Lendo a ficha do Google, o site e cada diretório cadastrado. Leva uns 15 segundos.'
      : 'Buscando a última verificação...';
    return bloco;
  }

  if (e.estado === 'sem_perfil' || e.estado === 'erro') {
    contador.textContent = '—';
    nota.className = 'bloco-nota nap-erro';
    nota.textContent = e.erro;
    if (e.estado === 'erro') bloco.appendChild(napBotao(clienteId, 'Tentar de novo'));
    return bloco;
  }

  if (e.estado === 'nunca' || e.estado === 'nao_carregado') {
    contador.textContent = '—';
    nota.textContent = 'Este cliente ainda não teve o NAP conferido. A verificação compara a ficha do Google com o site e com os diretórios cujo endereço estiver cadastrado abaixo.';
    bloco.appendChild(napBotao(clienteId, 'Conferir agora'));
    bloco.appendChild(napMontarEditor(clienteId));
    return bloco;
  }

  const d = e.dados;
  if (!d) return bloco;

  if (d.erro) {
    contador.textContent = '—';
    nota.className = 'bloco-nota nap-erro';
    nota.textContent = d.erro;
    bloco.appendChild(napBotao(clienteId, 'Tentar de novo'));
    return bloco;
  }

  contador.textContent = d.divergencias === 0 ? 'nenhuma divergência' : `${d.divergencias} divergência${d.divergencias > 1 ? 's' : ''}`;
  if (d.divergencias === 0) contador.classList.add('completo');
  else contador.classList.add('nap-contador-grave');

  const partes = [`Conferido ${auditoriaQuando(d.quando)}`];
  if (d.incompletos) partes.push(`${d.incompletos} campo(s) diferindo só no detalhe`);
  if (d.formatacoes) partes.push(`${d.formatacoes} diferença(s) só de escrita`);
  if (d.naoLidas) partes.push(`${d.naoLidas} fonte(s) que não deu para ler`);
  nota.textContent = partes.join(' · ') + '. A régua é a ficha do Google.';

  bloco.appendChild(napBotao(clienteId, 'Conferir de novo'));

  if (d.aviso) {
    const aviso = document.createElement('p');
    aviso.className = 'nap-aviso';
    aviso.textContent = d.aviso;
    bloco.appendChild(aviso);
  }

  bloco.appendChild(napMontarRegua(d.referencia));

  (Array.isArray(d.fontes) ? d.fontes : []).forEach(f => bloco.appendChild(napMontarFonte(f)));

  bloco.appendChild(napMontarEditor(clienteId));
  return bloco;
}

function napBotao(clienteId, texto) {
  const e = Nap.estadoDe(clienteId);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'auditoria-botao nap-botao';
  b.textContent = texto;
  b.disabled = e.estado === 'rodando' || e.estado === 'carregando';
  b.addEventListener('click', () => Nap.carregarCliente(clienteId, true));
  return b;
}

/* A régua, à vista. Sem ela a tela diria "divergente" sem mostrar contra o
   quê, e quem fosse arrumar o perfil teria que abrir o Google de qualquer
   jeito, que é o trabalho que esta verificação existe para tirar. */
function napMontarRegua(ref) {
  const caixa = document.createElement('div');
  caixa.className = 'nap-regua';
  if (!ref) return caixa;

  const linhas = NAP_CAMPOS_REGUA
    .filter(([campo]) => ref[campo])
    .map(([campo, rotulo]) => `
      <div class="nap-regua-linha">
        <span class="nap-regua-rotulo">${escapar(rotulo)}</span>
        <span class="nap-regua-valor">${escapar(ref[campo])}</span>
      </div>`)
    .join('');

  caixa.innerHTML = `
    <div class="nap-regua-titulo">A régua: a ficha do Google Meu Negócio</div>
    ${linhas}
    ${ref.semEndereco ? '<div class="nap-regua-nota">Perfil sem endereço público: atende em área de serviço. Endereço, número e CEP ficaram fora da comparação.</div>' : ''}`;
  return caixa;
}

function napMontarFonte(f) {
  const caixa = document.createElement('div');
  caixa.className = 'nap-fonte';

  const cab = document.createElement('div');
  cab.className = 'nap-fonte-cabecalho';

  const titulo = document.createElement('div');
  titulo.className = 'nap-fonte-titulo';
  titulo.innerHTML = `<strong>${escapar(f.rotulo)}</strong>${f.url ? `<span class="nap-fonte-url">${escapar(f.url)}</span>` : ''}`;
  cab.appendChild(titulo);

  const selo = document.createElement('span');
  selo.className = 'nap-fonte-selo';
  cab.appendChild(selo);
  caixa.appendChild(cab);

  /* Leitura que falhou não entra na contagem de divergência e não é pintada
     de vermelho: 403 de anti-bot é falha nossa de leitura, não afirmação
     sobre a ficha do cliente. */
  if (f.erro) {
    caixa.classList.add('nap-fonte-cega');
    selo.textContent = 'não li';
    const p = document.createElement('p');
    p.className = 'nap-fonte-erro';
    p.textContent = `Não consegui ler: ${f.erro}.`;
    caixa.appendChild(p);
    return caixa;
  }

  const comparacoes = Array.isArray(f.comparacoes) ? f.comparacoes : [];
  const divergentes = comparacoes.filter(c => c.veredito === 'divergente');
  const dizMenos = comparacoes.filter(c => c.veredito === 'incompleto');
  /* O que vai virar etiqueta é o que NÃO foi aberto acima. Sem esta
     subtração o campo "só o detalhe" aparecia duas vezes na mesma ficha,
     uma aberto e outra na fileira de etiquetas. */
  const resto = comparacoes.filter(c => c.veredito !== 'divergente' && c.veredito !== 'incompleto');

  if (divergentes.length) {
    caixa.classList.add('nap-fonte-grave');
    selo.classList.add('nap-selo-grave');
    selo.textContent = `${divergentes.length} divergência${divergentes.length > 1 ? 's' : ''}`;
  } else {
    if (dizMenos.length) {
      caixa.classList.add('nap-fonte-parcial');
      selo.classList.add('nap-selo-parcial');
      selo.textContent = `${dizMenos.length} no detalhe`;
    } else {
      caixa.classList.add('nap-fonte-ok');
      selo.classList.add('nap-selo-ok');
      selo.textContent = 'confere';
    }
  }

  divergentes.forEach(c => caixa.appendChild(napMontarComparacao(c, true)));

  /* 'só o detalhe' abre também, logo depois das divergências: a ação dele
     é específica ("falta o complemento Galpão A") e não cabe numa
     etiqueta. */
  dizMenos.forEach(c => caixa.appendChild(napMontarComparacao(c, false)));

  /* O que confere vira uma linha só. Trinta linhas verdes empurrariam as
     vermelhas para fora da tela, e é a vermelha que precisa ser vista. */
  if (resto.length) {
    const compacto = document.createElement('div');
    compacto.className = 'nap-compacto';
    compacto.innerHTML = resto.map(c => `
      <span class="nap-compacto-item nap-v-${escapar(c.veredito)}" title="${escapar(c.nota)}">
        ${escapar(c.campo)}: ${escapar(NAP_ROTULO[c.veredito] || c.veredito)}
      </span>`).join('');
    caixa.appendChild(compacto);
  }

  return caixa;
}

function napMontarComparacao(c, destacar) {
  const div = document.createElement('div');
  div.className = `nap-comparacao${destacar ? ' nap-comparacao-grave' : ''}`;
  div.innerHTML = `
    <div class="nap-comparacao-topo">
      <span class="nap-campo">${escapar(c.campo)}</span>
      <span class="nap-veredito nap-v-${escapar(c.veredito)}">${escapar(NAP_ROTULO[c.veredito] || c.veredito)}</span>
    </div>
    <div class="nap-valores">
      <span class="nap-valor"><em>no Google</em> ${escapar(c.esperado || '(vazio)')}</span>
      <span class="nap-valor nap-valor-errado"><em>aqui</em> ${escapar(c.encontrado || '(não achei)')}</span>
    </div>
    <p class="nap-nota">${escapar(c.nota)}</p>`;
  return div;
}

/* ============================================================
   ENDEREÇOS DOS PERFIS

   Não existe API que diga onde está o perfil deste cliente no Apontador, e
   procurar pelo nome devolveria o homônimo de outra cidade. Comparar NAP
   contra a ficha da empresa errada é pior do que não comparar. Então o
   endereço é colado uma vez, aqui, e a conferência passa a ser automática
   para sempre.

   A lista oferecida é a dos diretórios já marcados no cadastro abaixo: se
   ninguém disse que o cliente tem perfil no iFood, não faz sentido pedir o
   endereço dele.
   ============================================================ */

/* O aviso de leitura ao lado do campo.

   Sem isso, o caminho natural era: ela marca Instagram no cadastro, cola o
   endereço (que 21 dos 30 sites de cliente já linkam, então é o que ela tem
   à mão), e recebe "não consegui ler". Repetido em 21 clientes, o painel
   passa a impressão de estar quebrado, quando o que acontece é que o
   Instagram não entrega NAP para robô nenhum sem login.

   O aviso não trava o campo. Cadastrar o endereço continua valendo: se a
   leitura mudar, o cadastro já está feito e a rodada seguinte aproveita. */
const NAP_AVISO_LEITURA = {
  exige_login: 'O robô não consegue ler: a página só monta depois do login. Pode cadastrar, mas a conferência vai sair como "não consegui ler" até isso mudar.',
  bloqueia: 'Este site recusa o robô na porta (403). Pode cadastrar, mas hoje a conferência não lê.',
  le: 'O robô lê esta ficha.',
};

function napAvisoDeLeitura(id) {
  const v = (Nap.leitura || {})[id];
  /* Diretório que eu não testei não ganha aviso nenhum. Inventar "deve
     funcionar" aqui seria afirmar o que não medi. */
  if (!v || !NAP_AVISO_LEITURA[v]) return '';
  return `<span class="nap-leitura nap-leitura-${escapar(v)}">${escapar(NAP_AVISO_LEITURA[v])}</span>`;
}

function napMontarEditor(clienteId) {
  const e = Nap.estadoDe(clienteId);
  const salvos = Array.isArray(e.diretorios) ? e.diretorios : [];
  const catalogo = Nap.catalogo || {};

  const caixa = document.createElement('div');
  caixa.className = 'nap-editor';

  /* Marcados no checklist e os que já têm endereço gravado vêm primeiro: é
     onde ela vai digitar. O resto do catálogo vem depois, atrás de um
     "mostrar os outros".

     Antes o editor mostrava SÓ os marcados, e isso era uma porta trancada:
     para colar um endereço era preciso antes achar e marcar o checkbox lá
     embaixo. O endereço é a informação que faz a conferência acontecer, então
     ele não pode depender de outro passo. Marcar continua servindo para
     ordenar e para a auditoria, mas não trava mais nada. */
  const cadastrados = typeof dirLer === 'function' ? dirLer(clienteId, false) : {};
  const todos = Object.keys(catalogo);
  const primeiro = todos.filter(id => cadastrados[id] === true || salvos.some(s => s.id === id));
  const resto = todos.filter(id => !primeiro.includes(id));
  const ids = e.mostrarTodos ? [...primeiro, ...resto] : primeiro;

  const abrir = document.createElement('button');
  abrir.type = 'button';
  abrir.className = 'nap-editor-abrir';
  abrir.textContent = e.editando
    ? 'Fechar os endereços dos perfis'
    : `Endereços dos perfis (${salvos.length} cadastrado${salvos.length === 1 ? '' : 's'})`;
  abrir.addEventListener('click', () => {
    Nap.porCliente[clienteId] = { ...e, editando: !e.editando };
    renderizarDiretorios();
  });
  caixa.appendChild(abrir);

  if (!e.editando) {
    if (salvos.length === 0) {
      const p = document.createElement('p');
      p.className = 'bloco-nota';
      p.textContent = 'Cole aqui o endereço da ficha do cliente em cada diretório. A conferência passa a comparar a ficha do Google com cada um deles.';
      caixa.appendChild(p);
    }
    return caixa;
  }

  const form = document.createElement('div');
  form.className = 'nap-editor-form';

  if (ids.length === 0) {
    form.innerHTML = '<p class="bloco-nota">Nenhum diretório marcado neste cliente. Abra "mostrar o catálogo inteiro" abaixo e cole o endereço onde ele tiver ficha.</p>';
  } else {
    form.innerHTML = ids.map(id => {
      const atual = salvos.find(s => s.id === id);
      return `
        <label class="nap-editor-linha">
          <span class="nap-editor-rotulo">${escapar(catalogo[id] || id)}</span>
          <input type="url" class="nap-editor-url" data-dir-id="${escapar(id)}"
                 placeholder="https://..." value="${escapar(atual ? atual.url : '')}">
          ${napAvisoDeLeitura(id)}
        </label>`;
    }).join('');
  }
  caixa.appendChild(form);

  /* O catálogo inteiro fica atrás de um clique: dezessete campos abertos de
     uma vez escondem os que importam. */
  if (resto.length) {
    const mais = document.createElement('button');
    mais.type = 'button';
    mais.className = 'nap-editor-mais';
    mais.textContent = e.mostrarTodos
      ? 'Mostrar só os diretórios deste cliente'
      : `Mostrar o catálogo inteiro (${resto.length} diretório${resto.length === 1 ? '' : 's'} a mais)`;
    mais.addEventListener('click', () => {
      /* Antes de trocar a visão, guarda o que já foi digitado e ainda não foi
         gravado: redesenhar sem isso apagaria o endereço na cara dela. */
      const digitado = [...form.querySelectorAll('.nap-editor-url')]
        .map(i => ({ id: i.dataset.dirId, url: i.value.trim() }))
        .filter(x => x.url);
      const juntos = [...digitado];
      for (const s of salvos) if (!juntos.some(x => x.id === s.id)) juntos.push(s);
      Nap.porCliente[clienteId] = { ...e, diretorios: juntos, mostrarTodos: !e.mostrarTodos };
      renderizarDiretorios();
    });
    caixa.appendChild(mais);
  }

  if (e.erroSalvar) {
    const p = document.createElement('p');
    p.className = 'bloco-nota nap-erro';
    p.textContent = e.erroSalvar;
    caixa.appendChild(p);
  }

  const salvar = document.createElement('button');
  salvar.type = 'button';
  salvar.className = 'auditoria-botao nap-botao';
  salvar.textContent = e.salvando ? 'Gravando...' : 'Gravar e conferir';
  salvar.disabled = !!e.salvando;
  salvar.addEventListener('click', () => {
    const lista = [...form.querySelectorAll('.nap-editor-url')]
      .map(i => ({ id: i.dataset.dirId, url: i.value.trim() }))
      .filter(x => x.url);
    Nap.salvarDiretorios(clienteId, lista);
  });
  caixa.appendChild(salvar);

  const nota = document.createElement('p');
  nota.className = 'bloco-nota';
  nota.textContent = 'Cole o endereço da ficha do cliente em cada diretório, não o da busca. '
    + 'Confira que a ficha é mesmo dele antes de colar: existem dois Dr. Ivan Montenegro ginecologistas em Volta Redonda, '
    + 'e o perfil do homônimo bate nome e CEP com a ficha do Google. '
    + 'Campo vazio tira o diretório da conferência.';
  caixa.appendChild(nota);

  return caixa;
}

console.log('✓ nap-verificacao.js carregado');
