// Canal privado do ensaio: solicita ao próprio worker seu handler de SIGTERM.
if (process.send) {
  process.on('message', message => {
    if (message?.type !== 'integration_shutdown') return;
    process.emit('SIGTERM');
    if (process.connected) process.disconnect();
  });
}
