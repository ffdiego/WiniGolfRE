# Servidor web do WiniGolf (página + partidas).
#   docker build -t winigolf .
#   docker run --rm -p 8080:8080 winigolf

FROM node:22-alpine AS page
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
COPY simulator/assets/audio/ ../simulator/assets/audio/
# O Vite grava em ../simulator/src/Winigolf.Server/wwwroot
RUN npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS server
WORKDIR /src
COPY simulator/Directory.Build.props simulator/
COPY simulator/src/Winigolf.Physics/ simulator/src/Winigolf.Physics/
COPY simulator/src/Winigolf.Game/GameSession.cs simulator/src/Winigolf.Game/
COPY simulator/src/Winigolf.Server/ simulator/src/Winigolf.Server/
COPY docs/dados/campos/ docs/dados/campos/
COPY --from=page /src/simulator/src/Winigolf.Server/wwwroot/ simulator/src/Winigolf.Server/wwwroot/
RUN dotnet publish simulator/src/Winigolf.Server -c Release -o /app -p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=server /app ./
# A porta vem de appsettings.json ou de WINIGOLF_Server__Port.
ENV ASPNETCORE_HTTP_PORTS=
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "Winigolf.Server.dll"]
