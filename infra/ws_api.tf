locals {
  ws_handlers = {
    connect    = "$connect"
    disconnect = "$disconnect"
  }
}

resource "aws_cloudwatch_log_group" "ws" {
  for_each = local.ws_handlers

  name              = "/aws/lambda/${var.project_name}-${var.environment}-ws-${each.key}"
  retention_in_days = 7
}

resource "aws_iam_role" "ws_connect_exec" {
  name               = "${var.project_name}-${var.environment}-ws-connect-exec"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "ws_connect_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.ws["connect"].arn}:*"]
  }
}

resource "aws_iam_role_policy" "ws_connect_logs" {
  name   = "${var.project_name}-${var.environment}-ws-connect-logs"
  role   = aws_iam_role.ws_connect_exec.id
  policy = data.aws_iam_policy_document.ws_connect_logs.json
}

data "aws_iam_policy_document" "ws_connect_dynamodb" {
  statement {
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem"]
    resources = [aws_dynamodb_table.main.arn]
  }
}

resource "aws_iam_role_policy" "ws_connect_dynamodb" {
  name   = "${var.project_name}-${var.environment}-ws-connect-dynamodb"
  role   = aws_iam_role.ws_connect_exec.id
  policy = data.aws_iam_policy_document.ws_connect_dynamodb.json
}

resource "aws_iam_role" "ws_disconnect_exec" {
  name               = "${var.project_name}-${var.environment}-ws-disconnect-exec"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "ws_disconnect_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.ws["disconnect"].arn}:*"]
  }
}

resource "aws_iam_role_policy" "ws_disconnect_logs" {
  name   = "${var.project_name}-${var.environment}-ws-disconnect-logs"
  role   = aws_iam_role.ws_disconnect_exec.id
  policy = data.aws_iam_policy_document.ws_disconnect_logs.json
}

data "aws_iam_policy_document" "ws_disconnect_dynamodb" {
  statement {
    actions   = ["dynamodb:GetItem", "dynamodb:DeleteItem"]
    resources = [aws_dynamodb_table.main.arn]
  }
}

resource "aws_iam_role_policy" "ws_disconnect_dynamodb" {
  name   = "${var.project_name}-${var.environment}-ws-disconnect-dynamodb"
  role   = aws_iam_role.ws_disconnect_exec.id
  policy = data.aws_iam_policy_document.ws_disconnect_dynamodb.json
}

resource "aws_lambda_function" "ws" {
  for_each = local.ws_handlers

  function_name    = "${var.project_name}-${var.environment}-ws-${each.key}"
  role             = each.key == "connect" ? aws_iam_role.ws_connect_exec.arn : aws_iam_role.ws_disconnect_exec.arn
  filename         = "${path.module}/../apps/api/dist/ws/${each.key}.zip"
  source_code_hash = filebase64sha256("${path.module}/../apps/api/dist/ws/${each.key}.zip")
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  memory_size      = 256
  timeout          = 10

  environment {
    variables = each.key == "connect" ? {
      TABLE_NAME       = aws_dynamodb_table.main.name
      AUTH0_ISSUER_URL = var.auth0_issuer_url
      AUTH0_AUDIENCE   = var.auth0_audience
      LOG_LEVEL        = "info"
      } : {
      TABLE_NAME = aws_dynamodb_table.main.name
      LOG_LEVEL  = "info"
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.ws,
    aws_iam_role_policy.ws_connect_logs,
    aws_iam_role_policy.ws_connect_dynamodb,
    aws_iam_role_policy.ws_disconnect_logs,
    aws_iam_role_policy.ws_disconnect_dynamodb,
  ]
}

resource "aws_apigatewayv2_api" "ws" {
  name                       = "${var.project_name}-${var.environment}-ws-api"
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"
}

resource "aws_apigatewayv2_stage" "ws" {
  api_id      = aws_apigatewayv2_api.ws.id
  name        = var.environment
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = 20
    throttling_burst_limit = 50
  }
}

resource "aws_apigatewayv2_integration" "ws" {
  for_each = local.ws_handlers

  api_id             = aws_apigatewayv2_api.ws.id
  integration_type   = "AWS_PROXY"
  integration_method = "POST"
  integration_uri    = aws_lambda_function.ws[each.key].invoke_arn
}

resource "aws_apigatewayv2_route" "ws" {
  for_each = local.ws_handlers

  api_id    = aws_apigatewayv2_api.ws.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.ws[each.key].id}"
}

resource "aws_lambda_permission" "ws" {
  for_each = local.ws_handlers

  statement_id  = "AllowWsApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ws[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/*/${each.value}"
}
