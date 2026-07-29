require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const { Client, GatewayIntentBits } = require('discord.js');

const app = express();

// Middlewares
app.use(cors());
app.use(express.json());

// Rota para entregar o arquivo teste.html
app.get('/teste', (req, res) => {
    res.sendFile(path.join(__dirname, 'teste.html'));
});

// Redireciona a raiz para a página de teste
app.get('/', (req, res) => {
    res.redirect('/teste');
});

let db;
// Armazenamento temporário dos códigos de recuperação por DM
const codigosRecuperacao = {};

// Configuração do Bot do Discord
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.DirectMessages
    ]
});

// Login do Bot usando o .env
const DISCORD_BOT_TOKEN = process.env.DISCORD_TOKEN || process.env.DISCORD_BOT_TOKEN || "SEU_TOKEN_AQUI";
client.login(DISCORD_BOT_TOKEN);

client.once('ready', () => {
    console.log(`🤖 Bot do Discord conectado como: ${client.user.tag}`);
});

// Conectar/Criar Banco de Dados SQLite
(async () => {
    db = await open({
        filename: './database.db',
        driver: sqlite3.Database
    });

    await db.exec(`
        CREATE TABLE IF NOT EXISTS usuarios (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            usuario TEXT UNIQUE,
            senha TEXT,
            ip TEXT
        );

        CREATE TABLE IF NOT EXISTS carros (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nome TEXT,
            imagem TEXT,
            link TEXT
        );

        CREATE TABLE IF NOT EXISTS feedbacks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            carro_id INTEGER,
            autor TEXT,
            nota INTEGER,
            comentario TEXT,
            data TEXT
        );
    `);

    // Adiciona coluna 'ip' caso o banco já existisse sem ela
    try {
        await db.exec(`ALTER TABLE usuarios ADD COLUMN ip TEXT;`);
    } catch (e) {}

    console.log('✅ Banco de dados SQLite conectado e pronto!');
})();

// =======================================
// ROTAS DE AUTENTICAÇÃO E CADASTRO
// =======================================

// CADASTRO COM LIMITE DE 2 CONTAS POR IP
app.post('/api/cadastrar', async (req, res) => {
    const { usuario, senha } = req.body;
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

    if (!usuario || !senha) {
        return res.status(400).json({ success: false, message: 'Preencha usuário e senha!' });
    }

    try {
        // Verifica quantas contas existem com este IP
        const countResult = await db.get('SELECT COUNT(*) as total FROM usuarios WHERE ip = ?', [clientIp]);
        
        if (countResult && countResult.total >= 2) {
            return res.status(403).json({ 
                success: false, 
                message: 'Limite atingido! Você só pode cadastrar no máximo 2 contas por IP.' 
            });
        }

        await db.run('INSERT INTO usuarios (usuario, senha, ip) VALUES (?, ?, ?)', [usuario, senha, clientIp]);
        
        console.log(`[CADASTRO] Usuário: ${usuario} | IP: ${clientIp} (${countResult.total + 1}/2)`);
        res.json({ success: true, message: 'Conta criada com sucesso!' });

    } catch (err) {
        if (err.message && err.message.includes('UNIQUE constraint failed')) {
            return res.status(400).json({ success: false, message: 'Usuário já existe!' });
        }
        res.status(500).json({ success: false, message: 'Erro ao cadastrar usuário.' });
    }
});

// LOGIN
app.post('/api/login', async (req, res) => {
    const { usuario, senha } = req.body;

    if (usuario === 'robinho' && senha === '123123') {
        return res.json({ success: true, admin: true, usuario: 'robinho' });
    }

    const user = await db.get('SELECT * FROM usuarios WHERE usuario = ? AND senha = ?', [usuario, senha]);
    if (user) {
        res.json({ success: true, admin: false, usuario: user.usuario });
    } else {
        res.status(401).json({ success: false, message: 'Usuário ou senha incorreta' });
    }
});

// ==========================================
// ROTA: SOLICITAR CÓDIGO VIA DM DO DISCORD
// ==========================================
app.post('/api/solicitar-codigo', async (req, res) => {
    const { usuario, discordId } = req.body;

    if (!usuario || !discordId) {
        return res.status(400).json({ sucesso: false, mensagem: "Usuário ou ID do Discord não informado!" });
    }

    const user = await db.get('SELECT * FROM usuarios WHERE usuario = ?', [usuario]);
    if (!user && usuario !== 'robinho') {
        return res.status(404).json({ sucesso: false, mensagem: 'Usuário não encontrado!' });
    }

    const codigo = Math.floor(100000 + Math.random() * 900000).toString();

    codigosRecuperacao[usuario] = {
        codigo: codigo,
        expiraEm: Date.now() + 10 * 60 * 1000 // Expira em 10 minutos
    };

    try {
        const userDiscord = await client.users.fetch(discordId);
        
        await userDiscord.send(
            `🔑 **Código de Recuperação - Museu do Robinho**\n\n` +
            `Olá, **${userDiscord.username}**!\n` +
            `Seu código para redefinir a senha da conta **${usuario}** é: **\`${codigo}\`**\n\n` +
            `*Este código expira em 10 minutos. Se não foi você quem solicitou, ignore esta mensagem.*`
        );

        return res.json({ sucesso: true, mensagem: "Código enviado com sucesso para sua DM do Discord!" });

    } catch (error) {
        console.error("Erro ao enviar DM:", error);
        
        if (error.code === 50007) {
            return res.status(400).json({ 
                sucesso: false, 
                mensagem: "Não foi possível enviar DM. Abra as Mensagens Diretas nas suas configurações do Discord!" 
            });
        }

        return res.status(500).json({ 
            sucesso: false, 
            mensagem: "Erro ao tentar enviar a mensagem no Discord." 
        });
    }
});

// ==========================================
// ROTA: VALIDAR CÓDIGO E REDEFINIR SENHA
// ==========================================
app.post('/api/redefinir-senha', async (req, res) => {
    const { usuario, codigo, novaSenha } = req.body;

    if (usuario === 'robinho') {
        return res.status(403).json({ sucesso: false, mensagem: 'Senha do Admin não pode ser redefinida!' });
    }

    const registro = codigosRecuperacao[usuario];

    if (!registro) {
        return res.status(400).json({ sucesso: false, mensagem: "Nenhum código foi solicitado para este usuário." });
    }

    if (Date.now() > registro.expiraEm) {
        delete codigosRecuperacao[usuario];
        return res.status(400).json({ sucesso: false, mensagem: "O código expirou. Solicite um novo!" });
    }

    if (registro.codigo !== codigo) {
        return res.status(400).json({ sucesso: false, mensagem: "Código incorreto!" });
    }

    await db.run('UPDATE usuarios SET senha = ? WHERE usuario = ?', [novaSenha, usuario]);
    delete codigosRecuperacao[usuario];

    return res.json({ sucesso: true, mensagem: "Senha redefinida com sucesso!" });
});

// =======================================
// ROTAS DE CARROS & FEEDBACKS
// =======================================

app.get('/api/carros', async (req, res) => {
    const carros = await db.all('SELECT * FROM carros ORDER BY id DESC');
    for (let carro of carros) {
        carro.feedbacks = await db.all('SELECT * FROM feedbacks WHERE carro_id = ? ORDER BY id DESC', [carro.id]);
    }
    res.json(carros);
});

app.post('/api/carros', async (req, res) => {
    const { nome, imagem, link } = req.body;
    await db.run('INSERT INTO carros (nome, imagem, link) VALUES (?, ?, ?)', [nome, imagem, link]);
    res.json({ success: true });
});

app.delete('/api/carros/:id', async (req, res) => {
    const { id } = req.params;
    await db.run('DELETE FROM carros WHERE id = ?', [id]);
    await db.run('DELETE FROM feedbacks WHERE carro_id = ?', [id]);
    res.json({ success: true });
});

app.post('/api/feedbacks', async (req, res) => {
    const { carro_id, autor, nota, comentario } = req.body;
    const data = new Date().toLocaleDateString('pt-BR');
    await db.run('INSERT INTO feedbacks (carro_id, autor, nota, comentario, data) VALUES (?, ?, ?, ?, ?)', [carro_id, autor, nota, comentario, data]);
    res.json({ success: true });
});

// Inicialização do Servidor com a porta compatível com o Render
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Servidor Backend rodando na porta ${PORT}`);
});