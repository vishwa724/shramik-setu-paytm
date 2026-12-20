# Risk service (underwriting limit + attendance anomaly). Synthetic training data only.
FROM python:3.14-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir scikit-learn==1.10.0 numpy fastapi==0.168.1 uvicorn
COPY risk ./risk
RUN useradd -r risk
USER risk
EXPOSE 8090
CMD ["uvicorn", "risk.app:app", "--host", "0.0.0.0", "--port", "8090"]
