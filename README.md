# Smart Service System v2.2 — PDV + estoque + pedidos (multi-balcão)

## Testar no seu computador
    npm install
    npm start        # abre em http://localhost:3000
Primeiro acesso: crie o administrador. Depois: Estoque > Etiquetas imprime os códigos de barras
de todos os produtos (serve para testar o leitor).

## Colocar no ar (Render) — resumo
1. Envie esta pasta para um repositório no GitHub (sem node_modules).
2. Render > New + > Blueprint > escolha o repositório. Ele lê o render.yaml (serviço + disco).
3. Confirme o plano e clique em Apply. Aguarde o build.
4. Abra o endereço https://....onrender.com e crie o administrador.
5. Em Admin > Banco de dados deve aparecer "Armazenamento persistente configurado".
O disco persistente é o que impede a perda de dados. Sem ele (plano gratuito) tudo é apagado
a cada reinício. Para trocar o nome da loja, edite LOJA_NOME nas variáveis de ambiente.

## Atualizar uma versão antiga
Substitua server.js, package.json, render.yaml e a pasta public/ juntos. Os dados são migrados
automaticamente. Depois dê Ctrl+F5 no navegador.

## Leitor de código de barras
Use leitor USB ou Bluetooth em modo teclado (padrão) com Enter no final da leitura.
Basta clicar no campo grande azul e bipar. Funciona no caixa, na lista de pedido, na conferência
de recebimento e nas transferências (envio e recebimento).

## Backup
Admin > Banco de dados > Baixar backup. Guarde uma cópia fora do servidor toda semana.

## Observação fiscal
Os cupons são NÃO FISCAIS. NFC-e exige integrar um emissor (certificado digital, CSC e SEFAZ).
