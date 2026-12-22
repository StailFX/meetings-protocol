pipeline {
  agent none
  stages {
    stage('Check & Build Frontend') {
      agent { docker { image 'node:22.18' } }
      steps {
        sh 'npm ci'
        sh 'npm run typecheck'
        sh 'npm test'
        sh 'npm run build:prod'
        archiveArtifacts artifacts: 'dist/**', fingerprint: true
      }
    }
    stage('Backend Test (SQLite + PostgreSQL 15)') {
      agent any
      steps {
        script {
          docker.image('postgres:15-alpine').withRun(
            '-e POSTGRES_USER=replica -e POSTGRES_PASSWORD=replica_test -e POSTGRES_DB=replica_test',
            'postgres -c max_connections=100'
          ) { pg ->
            docker.image('python:3.12-slim').inside("--link ${pg.id}:postgres") {
              withEnv([
                'HOME=/tmp',
                'REPLICA_TEST_POSTGRES_DSN=postgresql://replica:replica_test@postgres:5432/replica_test',
              ]) {
                sh '''
                  set -eu
                  python -m venv /tmp/replica-venv
                  /tmp/replica-venv/bin/pip install --no-cache-dir -r server/requirements.txt pytest
                  /tmp/replica-venv/bin/python -c '
import os, time, psycopg
dsn = os.environ["REPLICA_TEST_POSTGRES_DSN"]
for _ in range(60):
    try:
        with psycopg.connect(dsn) as conn:
            conn.execute("SELECT 1")
            break
    except Exception:
        time.sleep(0.5)
else:
    raise SystemExit("PostgreSQL did not become ready in time")
'
                  PYTHONPATH=. /tmp/replica-venv/bin/pytest -q -o cache_dir=/tmp/pytest_cache server/
                '''
              }
            }
          }
        }
      }
    }
  }
}
