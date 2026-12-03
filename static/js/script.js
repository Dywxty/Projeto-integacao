const API_BASE = window.WEATHER_API_URL || (window.location.port === '5000' ? '' : 'http://localhost:5000');
const MQTT_CONFIG = {
    host: 'broker.hivemq.com',
    port: 8884,
    path: '/mqtt',
    topic: 'senai510/lttl/relogio',
    alarmTopic: 'senai510/lttl/relogio/alarm',
    alarmStatusTopic: 'senai510/lttl/relogio/alarm/status'
};

const state = {
    history: [], last: null, lastSource: null, lastUpdatedAt: 0,
    dht: { temperature: null, humidity: null },
    serverMqttConnected: false, browserMqttConnected: false, mqttError: null,
    alarmTimestamps: [], alarmAckTimestamps: null, alarmSending: false
};
const POLL_INTERVAL_MS = 15 * 60 * 1000;
const BOARD_CLIMATE_INTERVAL_MS = 10 * 60 * 1000;
const MAX_ALARMES = 10;
let loadingLatest = false;
let mqttReconnectTimer = null;
let mqttClient = null;
const $ = (id) => document.getElementById(id);
const number = (value, fallback = null) => {
    if (value === null || value === undefined || value === '') return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};
function updateRealtimeClock() {
    const now = new Date();
    const time = now.toLocaleTimeString('pt-BR', {
        timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const date = now.toLocaleDateString('pt-BR', {
        timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric'
    });
    $('hero-clock').textContent = time;
    $('hero-date').textContent = date;
}
function setConnection(type, online, label) {
    const pill = $(type === 'api' ? 'api-pill' : 'mqtt-pill');
    if (type === 'api') {
        $('api-dot').className = online ? 'online' : '';
        $('api-status').textContent = label;
    }
    if (pill) {
        pill.textContent = online ? 'ONLINE' : label;
        pill.className = `connection-pill ${online ? 'online' : type === 'mqtt' ? 'pending' : 'offline'}`;
    }
    renderAlarmControl();
}
function conditionText(data) {
    return data.clima ||
        (data.temperatura >= 30 ? 'Quente' : data.temperatura <= 18 ? 'Frio' : data.umidade
            >= 80 ? 'Úmido' : 'Agradável');
}
function displayTime(data) {
    if (data.data_hora) {
        const parsed = new Date(data.data_hora);
        if (!Number.isNaN(parsed.getTime())) {
            return parsed.toLocaleTimeString('pt-BR', {
                timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit'
            });
        }
    }
    return (data.hora || '--:--').slice(0, 5);
}
function updateDashboard(data, source = 'api') {
    if (source === 'mqtt') {
        const sensorTemperature = data.sensor_temperatura === null
            || data.sensor_temperatura === undefined ? null : number(data.sensor_temperatura);
        const sensorHumidity = data.sensor_umidade === null
            || data.sensor_umidade === undefined ? null : number(data.sensor_umidade);
        if (sensorTemperature !== null) state.dht.temperature = sensorTemperature;
        if (sensorHumidity !== null) state.dht.humidity = sensorHumidity;
    }
    const temperature = number(data.temperatura);
    const humidity = number(data.umidade);
    const feelsLike = number(data.sensacao);
    const windSpeed = number(data.vento);
    const condition = conditionText(data);
    const time = displayTime(data);
    $('temperature').textContent = temperature === null ? '--' : temperature.toFixed(1);
    $('humidity').textContent = humidity === null ? '--' : Math.round(humidity);
    $('feels-like').textContent = feelsLike === null ? '--' : feelsLike.toFixed(1);
    $('wind-speed').textContent = windSpeed === null ? '--' : windSpeed.toFixed(1);
    $('local-temperature').textContent = state.dht.temperature === null
        ? '--' : state.dht.temperature.toFixed(1);
    $('local-humidity').textContent = state.dht.humidity === null
        ? '--' : Math.round(state.dht.humidity);
    $('condition').textContent = condition;
    $('detail-time').textContent = time;
    $('humidity-meter').style.width = `${Math.max(0, Math.min(100, humidity ?? 0))}%`;
    $('condition-description').textContent = `Atualizado às ${time} · Open-Meteo`;
    state.last = { ...data, temperatura: temperature, hora: time };
    $('last-sync').textContent = `ÚLTIMA LEITURA ${time}`;
    if (!state.history.some((item) => item.id === data.id && data.id)) state.history.push(state.last);
    state.history = state.history.slice(-12);
    $('detail-count').textContent = state.history.length; renderChart();
}
function renderChart() {
    const chart = $('temperature-chart');
    const points = state.history.filter((item) => Number.isFinite(item.temperatura)).slice(-5);
    const empty = chart.querySelector('.chart-empty');
    const previousChart = chart.querySelector('.chart-svg');
    if (previousChart) previousChart.remove();
    const labels = $('chart-labels');
    labels.replaceChildren();

    if (!points.length) {
        if (!empty) {
            const message = document.createElement('div');
            message.className = 'chart-empty';
            message.textContent = 'As leituras aparecerão aqui';
            chart.appendChild(message);
        }
        return;
    }

    if (empty) empty.remove();
    const width = chart.clientWidth || 500;
    const height = chart.clientHeight || 213;
    const x = (index) => (index / Math.max(points.length - 1, 1)) * width;
    const y = (temperature) => {
        const bounded = Math.max(15, Math.min(35, temperature));
        return height - ((bounded - 15) / 20) * height;
    };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'chart-svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'none');

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    line.setAttribute('points', points.map((item, index) =>
        `${x(index)},${y(item.temperatura)}`).join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#cbef72');
    line.setAttribute('stroke-width', '2');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(line);

    points.forEach((item, index) => {
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', x(index));
        circle.setAttribute('cy', y(item.temperatura));
        circle.setAttribute('r', '3');
        circle.setAttribute('fill', '#cbef72');
        svg.appendChild(circle);

        const label = document.createElement('span');
        label.textContent = displayTime(item);
        labels.appendChild(label);
    });
    chart.appendChild(svg);
}

function renderAlarmControl() {
    const canSend = state.serverMqttConnected || state.browserMqttConnected;
    const alarmesFuturos = state.alarmTimestamps.filter(
        (timestamp) => timestamp * 1000 > Date.now()
    );
    $('alarm-date').disabled = state.alarmSending;
    $('alarm-hour').disabled = state.alarmSending;
    $('alarm-minute').disabled = state.alarmSending;
    $('alarm-calendar').disabled = state.alarmSending;
    $('alarm-submit').disabled = state.alarmSending;
    $('alarm-count').textContent = `${alarmesFuturos.length}/${MAX_ALARMES}`;
    const confirmado = Array.isArray(state.alarmAckTimestamps)
        && sameAlarmLists(state.alarmAckTimestamps, state.alarmTimestamps);
    if (state.alarmSending) {
        $('alarm-status').textContent = 'ENVIANDO COMANDO...';
    } else if (alarmesFuturos.length === 0 && state.alarmTimestamps.length > 0) {
        $('alarm-status').textContent = 'TODOS OS ALARMES EXPIRARAM';
    } else if (state.alarmTimestamps.length === 0) {
        $('alarm-status').textContent = 'SEM ALARME AGENDADO';
    } else {
        $('alarm-status').textContent = confirmado
            ? 'LISTA CONFIRMADA PELA PLACA'
            : 'AGUARDANDO CONFIRMAÇÃO DA PLACA';
    }
    $('alarm-status').classList.toggle(
        'active',
        alarmesFuturos.length > 0 && confirmado
    );
    $('alarm-help').textContent = alarmesFuturos.length >= MAX_ALARMES
        ? 'Limite de 10 alarmes futuros; remova um para adicionar outro.'
        : state.serverMqttConnected
        ? 'Adicione até 10 horários. Cada alarme toca uma vez.'
        : state.browserMqttConnected
            ? 'Até 10 alarmes; cada horário toca uma vez (Brasília)'
            : `${state.mqttError || 'Sem conexão MQTT'} · a data pode ser editada, mas o envio aguarda conexão`;

    const lista = $('alarm-list');
    lista.replaceChildren();
    if (state.alarmTimestamps.length === 0) {
        const vazio = document.createElement('li');
        vazio.className = 'alarm-list-empty';
        vazio.textContent = 'Nenhum horário agendado';
        lista.appendChild(vazio);
        return;
    }

    state.alarmTimestamps.forEach((timestamp) => {
        const item = document.createElement('li');
        item.className = 'alarm-item';
        item.dataset.timestamp = timestamp;
        const horario = formatAlarmDate(timestamp);
        const expirado = timestamp * 1000 <= Date.now();
        if (expirado) item.classList.add('expired');
        const texto = document.createElement('span');
        texto.className = 'alarm-item-time';
        texto.textContent = expirado
            ? `Expirado · ${horario}`
            : horario;

        const remover = document.createElement('button');
        remover.type = 'button';
        remover.className = 'alarm-remove-button';
        remover.textContent = 'Remover';
        remover.setAttribute('aria-label', `Remover alarme de ${horario}`);
        remover.disabled = !canSend || state.alarmSending;
        remover.addEventListener('click', () => {
            controlAlarm(state.alarmTimestamps.filter((itemTimestamp) =>
                itemTimestamp !== timestamp));
        });

        item.append(texto, remover);
        lista.appendChild(item);
    });
}

function atualizarAlarmesExpirados() {
    let expirouAgora = false;
    document.querySelectorAll('.alarm-item:not(.expired)').forEach((item) => {
        const timestamp = Number(item.dataset.timestamp);
        if (timestamp * 1000 <= Date.now()) {
            item.classList.add('expired');
            item.querySelector('.alarm-item-time').textContent =
                `Expirado - desligado · ${formatAlarmDate(timestamp)}`;
            expirouAgora = true;
        }
    });
    if (expirouAgora) renderAlarmControl();
}

function sameAlarmLists(first, second) {
    return first.length === second.length
        && first.every((timestamp, index) => timestamp === second[index]);
}

function parseAlarmList(payload) {
    const valido = (timestamp) => Number.isSafeInteger(timestamp)
        && timestamp > 0 && timestamp <= 4294967295;
    if (Array.isArray(payload.timestamps)) {
        return payload.timestamps.length <= MAX_ALARMES
            && payload.timestamps.every(valido)
            ? payload.timestamps.slice().sort((a, b) => a - b)
            : null;
    }
    if (valido(payload.timestamp)) return [payload.timestamp];
    if (payload.timestamp === null) return [];
    return null;
}

function getBrasiliaDateTimeValue(date) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type).value;
    return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

function formatAlarmDate(timestamp) {
    return new Date(timestamp * 1000).toLocaleString('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
    });
}

function initializeAlarmInputs() {
    $('alarm-date').min = getBrasiliaDateTimeValue(new Date()).slice(0, 10);
    for (const [id, limite] of [['alarm-hour', 24], ['alarm-minute', 60]]) {
        const seletor = $(id);
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = id === 'alarm-hour' ? 'Hora' : 'Minuto';
        placeholder.disabled = true;
        placeholder.selected = true;
        seletor.appendChild(placeholder);

        for (let valor = 0; valor < limite; valor++) {
            const opcao = document.createElement('option');
            opcao.value = String(valor).padStart(2, '0');
            opcao.textContent = opcao.value;
            seletor.appendChild(opcao);
        }
    }
    updateAlarmTimeOptions();
}

function updateAlarmTimeOptions() {
    const agora = getBrasiliaDateTimeValue(new Date());
    const hoje = agora.slice(0, 10);
    const dataSelecionada = $('alarm-date').value;
    const horaAtual = Number(agora.slice(11, 13));
    const minutoAtual = Number(agora.slice(14, 16));
    const hora = $('alarm-hour');
    const minuto = $('alarm-minute');

    $('alarm-date').min = hoje;
    for (const opcao of hora.options) {
        if (opcao.value) {
            opcao.disabled = dataSelecionada === hoje
                && Number(opcao.value) < horaAtual;
        }
    }
    if (hora.selectedOptions[0]?.disabled) {
        hora.selectedIndex = 0;
        minuto.selectedIndex = 0;
    }

    const horaSelecionada = hora.value;
    for (const opcao of minuto.options) {
        if (opcao.value) {
            opcao.disabled = !horaSelecionada || (
                dataSelecionada === hoje
                && Number(horaSelecionada) === horaAtual
                && Number(opcao.value) <= minutoAtual
            );
        }
    }
    if (minuto.selectedOptions[0]?.disabled) {
        minuto.selectedIndex = 0;
    }
}

function showToast(message, isError = false) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2500);
}

function updateMqttIndicator() {
    const online = state.serverMqttConnected || state.browserMqttConnected;
    const label = online ? 'ONLINE' : 'INDISPONÍVEL';
    setConnection('mqtt', online, label);
}

async function loadStatus() {
    try {
        const statusResponse = await fetch(`${API_BASE}/status`, { cache: 'no-store' });
        if (statusResponse.ok) {
            const status = await statusResponse.json();
            state.serverMqttConnected = status.mqtt;
            state.mqttError = status.mqtt_erro;
            if (state.serverMqttConnected && Array.isArray(status.alarmes_agendados)) {
                state.alarmTimestamps = parseAlarmList({
                    timestamps: status.alarmes_agendados
                }) || [];
            }
            updateMqttIndicator();
            renderAlarmControl();
        }
    } catch (error) {
        state.serverMqttConnected = false;
        state.mqttError = 'Não foi possível consultar a API';
        updateMqttIndicator();
        renderAlarmControl();
    }
}

async function loadLatest() {
    if (loadingLatest) return;
    loadingLatest = true;
    try {
        const response = await fetch(`${API_BASE}/dados/ultimo`,
            { cache: 'no-store' }); if (!response.ok) throw new Error('API indisponível');
        const data = await response.json(); setConnection('api', true, 'API conectada');
        if (data.dados === null || data.temperatura === undefined) {
            setConnection('api', true, 'API online · sem leituras'); return;

        }
        updateDashboard(data);
        state.lastSource = 'api';
        state.lastUpdatedAt = data.data_hora ? Date.parse(data.data_hora) : Date.now();
        const historyResponse = await fetch(`${API_BASE}/dados`,
            { cache: 'no-store' }); if (historyResponse.ok) {
            const history = await historyResponse.json();
            const orderedHistory = history.slice().reverse().slice(-12);
            state.history = orderedHistory;
            $('detail-count').textContent = history.length;
            renderChart();
        }
    } catch (error) { setConnection('api', false, 'API desconectada'); }
    finally { loadingLatest = false; }
}

async function sendAlarmCommand(timestamps) {
    if (state.browserMqttConnected && mqttClient) {
        try {
            const message = new Paho.MQTT.Message(JSON.stringify({ timestamps }));
            message.destinationName = MQTT_CONFIG.alarmTopic;
            message.qos = 1;
            message.retained = true;
            mqttClient.send(message);
            return timestamps;
        } catch (error) {
            console.warn('Falha ao enviar pelo MQTT do navegador:', error);
            state.browserMqttConnected = false;
            updateMqttIndicator();
        }
    }

    let apiError = null;
    if (state.serverMqttConnected) {
        try {
            const response = await fetch(`${API_BASE}/alarme`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ timestamps })
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.erro || 'Falha ao enviar o comando');
            return result.timestamps;
        } catch (error) {
            apiError = error;
            if (!state.browserMqttConnected) throw error;
            console.warn('API MQTT indisponível; usando MQTT do navegador:', error);
        }
    }

    throw apiError || new Error('Sem conexão MQTT para enviar o alarme');
}

async function controlAlarm(timestamps) {
    const alarmAckBeforeSending = state.alarmAckTimestamps;
    const removendoAlarme = timestamps.length < state.alarmTimestamps.length;
    state.alarmSending = true;
    state.alarmAckTimestamps = null;
    renderAlarmControl();
    try {
        state.alarmTimestamps = await sendAlarmCommand(timestamps);
        showToast(removendoAlarme
            ? 'Alarme removido'
            : `${state.alarmTimestamps.length} alarme(s) agendado(s)`);
        return true;
    } catch (error) {
        state.alarmAckTimestamps = alarmAckBeforeSending;
        showToast(error.message || 'Não foi possível atualizar a lista', true);
        return false;
    } finally {
        state.alarmSending = false;
        renderAlarmControl();
    }
}
async function sendClimateToBoard() {
    if (!state.serverMqttConnected) return;
    try {
        const response = await fetch(`${API_BASE}/clima/publicar`, { method: 'POST' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.erro || 'Falha ao enviar clima para a placa');
        console.info('Clima enviado para a placa:', result.dados);
    } catch (error) {
        console.error('Não foi possível enviar o clima para a placa:', error);
    }
}
function connectMqtt() {
    if (typeof Paho === 'undefined') {
        setConnection('mqtt', false, 'BIBLIOTECA INDISPONÍVEL');
        return;
    }
    try {
        const client = new Paho.MQTT.Client(MQTT_CONFIG.host,
            MQTT_CONFIG.port, MQTT_CONFIG.path, `weather-${Date.now()}`);
        mqttClient = client;
        const reconnect = () => {
            if (mqttReconnectTimer) return;
            mqttReconnectTimer = setTimeout(() => {
                mqttReconnectTimer = null;
                connectMqtt();
            }, 5000);
        };
        client.onConnectionLost = (response) => {
            console.error('Conexão MQTT via WebSocket perdida:', response);
            state.browserMqttConnected = false;
            updateMqttIndicator();
            reconnect();
        };
        client.onMessageArrived = (message) => {
            try {
                const payload = JSON.parse(message.payloadString.replace(/^\uFEFF/, '').trim());
                if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
                    throw new Error('o payload precisa ser um objeto JSON');
                }
                if (message.destinationName === MQTT_CONFIG.alarmTopic) {
                    const timestamps = parseAlarmList(payload);
                    if (timestamps !== null) {
                        state.alarmTimestamps = timestamps;
                        renderAlarmControl();
                    } else {
                        console.warn('Comando MQTT de alarme inválido:', payload);
                    }
                    return;
                }
                if (message.destinationName === MQTT_CONFIG.alarmStatusTopic) {
                    const timestamps = parseAlarmList(payload);
                    if (payload.ok === true && timestamps !== null) {
                        state.alarmAckTimestamps = timestamps;
                        renderAlarmControl();
                    } else if (payload.ok === false) {
                        console.error('A placa rejeitou o alarme:', payload.erro);
                    }
                    return;
                }
                updateDashboard(payload, 'mqtt');
                state.lastSource = 'mqtt';
                state.lastUpdatedAt = Date.now();
            } catch (error) {
                console.warn('Mensagem MQTT inválida:', message.payloadString, error);
            }
        };
        client.connect({
            useSSL: true, onSuccess: () => {
                state.browserMqttConnected = true;
                client.subscribe(MQTT_CONFIG.topic);
                client.subscribe(MQTT_CONFIG.alarmTopic);
                client.subscribe(MQTT_CONFIG.alarmStatusTopic);
                updateMqttIndicator();
            }, onFailure: (error) => {
                console.error('Falha ao conectar ao MQTT via WebSocket:', error);
                state.browserMqttConnected = false;
                updateMqttIndicator();
                reconnect();
            }
        });
    } catch (error) {
        console.error('Erro ao iniciar cliente MQTT via WebSocket:', error);
        state.browserMqttConnected = false;
        updateMqttIndicator();
    }
}
$('refresh-button').addEventListener('click', () => {
    loadLatest();
    showToast('Atualizando leituras...');
});
$('alarm-calendar').addEventListener('click', () => {
    const dateInput = $('alarm-date');
    if (typeof dateInput.showPicker === 'function') {
        try {
            dateInput.showPicker();
        } catch (error) {
            console.warn('Não foi possível abrir o calendário nativo:', error);
            dateInput.focus();
            dateInput.click();
        }
    } else {
        dateInput.focus();
        dateInput.click();
    }
});
$('alarm-date').addEventListener('change', updateAlarmTimeOptions);
$('alarm-hour').addEventListener('change', updateAlarmTimeOptions);
$('alarm-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const alarmesAtuais = state.alarmTimestamps.filter(
        (timestamp) => timestamp * 1000 > Date.now()
    );
    if (alarmesAtuais.length >= MAX_ALARMES) {
        showToast(`O limite é de ${MAX_ALARMES} alarmes`, true);
        return;
    }
    const data = $('alarm-date').value;
    const hora = $('alarm-hour').value;
    const minuto = $('alarm-minute').value;
    if (!data || hora === '' || minuto === '') {
        showToast('Selecione a data, a hora e o minuto', true);
        return;
    }
    if (data < getBrasiliaDateTimeValue(new Date()).slice(0, 10)) {
        showToast('Escolha uma data de hoje ou futura', true);
        return;
    }
    const timestamp = Date.parse(`${data}T${hora}:${minuto}:00-03:00`);
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
        showToast('Escolha um horário futuro', true);
        return;
    }
    const novoTimestamp = Math.floor(timestamp / 1000);
    if (alarmesAtuais.includes(novoTimestamp)) {
        showToast('Esse horário já está na lista', true);
        return;
    }
    const novosAlarmes = [...alarmesAtuais, novoTimestamp].sort((a, b) => a - b);
    controlAlarm(novosAlarmes).then((enviado) => {
        if (enviado) {
            $('alarm-date').value = '';
            $('alarm-hour').selectedIndex = 0;
            $('alarm-minute').selectedIndex = 0;
        }
    });
});
$('history-button').addEventListener('click', () =>
    document.querySelector('.history-panel').scrollIntoView({ behavior: 'smooth' }));
initializeAlarmInputs();
setInterval(updateAlarmTimeOptions, 30000);
setInterval(atualizarAlarmesExpirados, 1000);
window.addEventListener('resize', renderChart); updateRealtimeClock();
setInterval(updateRealtimeClock, 1000);
loadLatest(); loadStatus().then(sendClimateToBoard); connectMqtt();
setInterval(loadLatest, POLL_INTERVAL_MS);
setInterval(loadStatus, 30000);
setInterval(() => {
    if (state.serverMqttConnected) sendClimateToBoard();
}, BOARD_CLIMATE_INTERVAL_MS);
